#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
phone_gateway.py — Termux ফোন SMS গেটওয়ে (primary-result.web.app)

ফোনের নিজের সিম দিয়ে SMS পাঠায়। ওয়েব অ্যাপ smsQueue/{schoolId}-তে
via:'phone' জব রাখে; এই স্ক্রিপ্ট প্রতি ২৫ সেকেন্ডে কিউ পড়ে, সময় হওয়া
জবের প্রত্যেক প্রাপককে termux-sms-send দিয়ে পাঠায়, তারপর জবের স্ট্যাটাস,
ইতিহাস (smsHistory) ও মাসের ব্যবহার (smsUsage) Firebase RTDB-তে লেখে।

শুধু Python স্ট্যান্ডার্ড লাইব্রেরি ব্যবহার করে — কোনো pip install লাগে না।

ব্যবহার (Termux-এ):
    python phone_gateway.py --setup     # প্রথমবার: লগইন + কনফিগ সংরক্ষণ
    python phone_gateway.py             # স্বাভাবিক: প্রতি ২৫ সেকেন্ডে পোল
    python phone_gateway.py --dry-run   # শুধু দেখবে কী পাঠাতো, কিছু পাঠাবে না
    python phone_gateway.py --once      # একবার পোল করে বেরিয়ে যাবে (পরীক্ষা)

কনফিগ ফাইল phone_gateway_config.json-এ শুধু refresh_token থাকে —
পাসওয়ার্ড কখনো সংরক্ষণ করা হয় না।

পরীক্ষার জন্য (শুধু টেস্ট হারনেসে ব্যবহার):
    PHONE_GATEWAY_IDENTITY_BASE / PHONE_GATEWAY_SECURETOKEN_BASE
    পরিবেশ ভ্যারিয়েবল দিয়ে Firebase Auth এন্ডপয়েন্ট বদলানো যায়।
"""

import getpass
import json
import os
import subprocess
import sys
import time
import traceback
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SCRIPT_DIR = Path(__file__).resolve().parent
CONFIG_PATH = SCRIPT_DIR / "phone_gateway_config.json"
LOG_PATH = SCRIPT_DIR / "phone_gateway.log"

POLL_INTERVAL_SECONDS = 25
TOKEN_REFRESH_MARGIN_SECONDS = 300  # মেয়াদ শেষের ৫ মিনিট আগে রিফ্রেশ
SMS_SEND_TIMEOUT_SECONDS = 120

IDENTITY_BASE = os.environ.get(
    "PHONE_GATEWAY_IDENTITY_BASE", "https://identitytoolkit.googleapis.com"
).rstrip("/")
SECURETOKEN_BASE = os.environ.get(
    "PHONE_GATEWAY_SECURETOKEN_BASE", "https://securetoken.googleapis.com"
).rstrip("/")


# ---------------------------------------------------------------- লগ ----

def log(message):
    """stdout + phone_gateway.log — দুই জায়গায় সময়সহ লেখে।"""
    stamp = datetime.now(timezone.utc).astimezone().strftime("%Y-%m-%d %H:%M:%S")
    line = "[{}] {}".format(stamp, message)
    print(line, flush=True)
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError:
        pass  # লগ ফাইলে লিখতে না পারলেও স্ক্রিপ্ট থামবে না


# ------------------------------------------------------------- সাহায্যকারী ----

def now_iso():
    """ওয়েব অ্যাপের new Date().toISOString()-এর মতো UTC ISO স্ট্রিং।"""
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def parse_iso(value):
    """ISO তারিখ পার্স করে; না পারলে None।"""
    if not isinstance(value, str) or not value.strip():
        return None
    text = value.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed


def month_key(when=None):
    """ওয়েব অ্যাপের monthKeyOf: 'YYYY-MM'।"""
    when = when or datetime.now(timezone.utc)
    return "{:04d}-{:02d}".format(when.year, when.month)


def _base36(number):
    digits = "0123456789abcdefghijklmnopqrstuvwxyz"
    if number <= 0:
        return "0"
    out = ""
    while number > 0:
        number, rest = divmod(number, 36)
        out = digits[rest] + out
    return out


def count_segments(message):
    """ওয়েব অ্যাপের countSegments()-এর হুবহু নিয়ম।

    বাংলা/Unicode থাকলে ৭০ অক্ষর/ভাগ, শুধু ইংরেজি (GSM) হলে ১৬০/ভাগ।
    JS-এর text.length UTF-16 ইউনিট গোনে, তাই এখানেও UTF-16 দৈর্ঘ্য ধরা হয়।
    """
    text = "" if message is None else str(message)
    is_unicode = any(ord(ch) > 0x7F for ch in text)
    per_segment = 70 if is_unicode else 160
    length = len(text.encode("utf-16-le")) // 2
    segments = 0 if length == 0 else max(1, -(-length // per_segment))
    return segments


# ----------------------------------------------------------------- কনফিগ ----

def load_config():
    if not CONFIG_PATH.exists():
        return None
    with open(CONFIG_PATH, "r", encoding="utf-8") as handle:
        return json.load(handle)


def save_config(config):
    """কনফিগ সংরক্ষণ — refresh_token ছাড়া কোনো গোপন তথ্য নয়।"""
    data = {
        "school_id": config.get("school_id", ""),
        "db_url": config.get("db_url", ""),
        "api_key": config.get("api_key", ""),
        "refresh_token": config.get("refresh_token", ""),
        "email": config.get("email", ""),
    }
    with open(CONFIG_PATH, "w", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
    try:
        os.chmod(CONFIG_PATH, 0o600)
    except OSError:
        pass
    return data


# ------------------------------------------------------------- Firebase ----

class FirebaseError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class FirebaseClient:
    """RTDB REST + Identity Toolkit REST — শুধু urllib দিয়ে।"""

    def __init__(self, config):
        self.school_id = str(config.get("school_id", "")).strip()
        self.db_url = str(config.get("db_url", "")).strip().rstrip("/")
        self.api_key = str(config.get("api_key", "")).strip()
        self.refresh_token = str(config.get("refresh_token", "")).strip()
        self.email = str(config.get("email", "")).strip()
        self.id_token = None
        self.token_expires_at = 0.0  # epoch সেকেন্ড

    # -- HTTP --

    @staticmethod
    def _http_json(url, method="GET", payload=None, content_type="application/json"):
        if payload is None:
            body = None
        elif content_type == "application/x-www-form-urlencoded":
            body = urllib.parse.urlencode(payload).encode("utf-8")
        else:
            body = json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(url, data=body, method=method)
        if body is not None:
            request.add_header("Content-Type", content_type)
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                raw = response.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as exc:
            detail = exc.read().decode("utf-8", "replace")[:300]
            raise FirebaseError(
                "HTTP {} {}: {}".format(exc.code, url.split("?")[0], detail),
                status=exc.code,
            )
        except urllib.error.URLError as exc:
            raise FirebaseError("নেটওয়ার্ক ত্রুটি {}: {}".format(url.split("?")[0], exc.reason))
        if not raw.strip():
            return None
        try:
            return json.loads(raw)
        except ValueError:
            raise FirebaseError("অবৈধ JSON উত্তর: {}".format(raw[:200]))

    # -- Auth --

    def sign_in(self, email, password):
        """একবারই পাসওয়ার্ড দিয়ে সাইন ইন; refresh_token ফেরত দেয়।"""
        url = "{}/v1/accounts:signInWithPassword?key={}".format(
            IDENTITY_BASE, urllib.parse.quote(self.api_key)
        )
        data = self._http_json(
            url,
            method="POST",
            payload={"email": email, "password": password, "returnSecureToken": True},
        ) or {}
        if not data.get("idToken") or not data.get("refreshToken"):
            raise FirebaseError("সাইন ইন ব্যর্থ: {}".format(str(data)[:200]))
        self.id_token = data["idToken"]
        self.refresh_token = data["refreshToken"]
        self.token_expires_at = time.time() + int(data.get("expiresIn", "3600"))
        return data

    def refresh_id_token(self):
        """refresh_token দিয়ে নতুন id_token নেয়; নতুন refresh_token এলে সংরক্ষণ করে।"""
        if not self.refresh_token:
            raise FirebaseError("refresh_token নেই — আবার --setup চালান।")
        url = "{}/v1/token?key={}".format(
            SECURETOKEN_BASE, urllib.parse.quote(self.api_key)
        )
        data = self._http_json(
            url,
            method="POST",
            payload={"grant_type": "refresh_token", "refresh_token": self.refresh_token},
            content_type="application/x-www-form-urlencoded",
        ) or {}
        if not data.get("id_token"):
            raise FirebaseError("টোকেন রিফ্রেশ ব্যর্থ: {}".format(str(data)[:200]))
        self.id_token = data["id_token"]
        self.token_expires_at = time.time() + int(data.get("expires_in", "3600"))
        new_refresh = str(data.get("refresh_token", "")).strip()
        if new_refresh and new_refresh != self.refresh_token:
            self.refresh_token = new_refresh
            # ঘোরানো (rotated) refresh_token ডিস্কে সংরক্ষণ করি।
            try:
                config = load_config() or {}
                config["refresh_token"] = new_refresh
                save_config(config)
            except OSError as exc:
                log("সতর্কতা: নতুন refresh_token সংরক্ষণ হয়নি: {}".format(exc))
        log("id_token রিফ্রেশ করা হয়েছে।")
        return data

    def ensure_token(self):
        """মেয়াদ ৫ মিনিটের কম থাকলে (বা টোকেন না থাকলে) রিফ্রেশ করে।"""
        if not self.id_token or time.time() > self.token_expires_at - TOKEN_REFRESH_MARGIN_SECONDS:
            self.refresh_id_token()

    # -- RTDB --

    def rtdb(self, method, path, payload=None, _retried=False):
        """{db_url}/<path>.json?auth=<idToken> — 401 হলে একবার রিফ্রেশ করে আবার চেষ্টা।"""
        self.ensure_token()
        url = "{}/{}.json?auth={}".format(
            self.db_url, path.strip("/"), urllib.parse.quote(self.id_token)
        )
        try:
            return self._http_json(url, method=method, payload=payload)
        except FirebaseError as exc:
            if exc.status == 401 and not _retried:
                log("401 পাওয়া গেছে — টোকেন রিফ্রেশ করে আবার চেষ্টা করছি।")
                self.refresh_id_token()
                return self.rtdb(method, path, payload, _retried=True)
            raise

    def get(self, path):
        return self.rtdb("GET", path)

    def put(self, path, payload):
        return self.rtdb("PUT", path, payload)

    def patch(self, path, payload):
        return self.rtdb("PATCH", path, payload)


# ------------------------------------------------------------------- SMS ----

def send_sms_via_termux(number, message):
    """termux-sms-send -n <number> <message> — returncode 0 মানেই পাঠানো হয়েছে।"""
    number = str(number or "").strip()
    if not number:
        return False, "নম্বর খালি"
    try:
        proc = subprocess.run(
            ["termux-sms-send", "-n", number, str(message or "")],
            capture_output=True,
            text=True,
            timeout=SMS_SEND_TIMEOUT_SECONDS,
        )
    except FileNotFoundError:
        return False, "termux-sms-send পাওয়া যায়নি (Termux:API ইনস্টল করুন)"
    except subprocess.TimeoutExpired:
        return False, "sms-send-timeout"
    if proc.returncode == 0:
        return True, ""
    detail = (proc.stderr or proc.stdout or "").strip()[:200]
    return False, detail or "exit-{}".format(proc.returncode)


# ------------------------------------------------------------------- কিউ ----

def job_is_due(job, now):
    if not isinstance(job, dict):
        return False
    if job.get("status") != "scheduled":
        return False
    if job.get("via") != "phone":
        return False
    send_at = parse_iso(job.get("sendAt"))
    if send_at is None:
        return True  # sendAt না থাকলে এখনই পাঠানোর জব ধরা হয়
    return send_at <= now


def process_job(client, school_id, job_id, job, dry_run=False):
    """একটি জবের সব প্রাপককে পাঠায়; ইতিহাস + ব্যবহার + জব স্ট্যাটাস লেখে।"""
    recipients = job.get("recipients") or []
    if not isinstance(recipients, list):
        recipients = []
    term_id = str(job.get("termId") or "")
    class_id = str(job.get("classId") or "")
    sent_by_name = str(job.get("createdBy") or "")
    stamp = _base36(int(time.time() * 1000))

    if dry_run:
        log("DRY-RUN জব {}: {} জন প্রাপক — কিছুই পাঠানো হবে না।".format(job_id, len(recipients)))
        for index, item in enumerate(recipients):
            item = item if isinstance(item, dict) else {}
            log("  DRY-RUN [{}] -> {}: {}".format(
                index + 1,
                str(item.get("to") or ""),
                str(item.get("message") or "")[:80],
            ))
        return {"sent": 0, "failed": 0, "segments": 0}

    results = []
    sent = 0
    failed = 0
    total_segments = 0
    for index, item in enumerate(recipients):
        item = item if isinstance(item, dict) else {}
        to = str(item.get("to") or "").strip()
        student_id = str(item.get("studentId") or "")
        student_name = str(item.get("studentName") or "")
        message = str(item.get("message") or "")
        segments = count_segments(message)
        total_segments += segments

        ok, error = send_sms_via_termux(to, message)
        if ok:
            sent += 1
        else:
            failed += 1
        log("জব {} [{}] {} -> {}: {}".format(
            job_id, index + 1, to, "পাঠানো হয়েছে" if ok else "ব্যর্থ",
            "" if ok else error,
        ))

        # ইতিহাসের সারি — ওয়েব অ্যাপের sendDirectSms()-এর হুবহু একই ক্ষেত্র।
        row = {
            "to": to,
            "studentId": student_id,
            "studentName": student_name,
            "message": message,
            "termId": term_id,
            "classId": class_id,
            "provider": "phone",
            "status": "sent" if ok else "failed",
            "segments": segments,
            "cost": 0,
            "sentAt": now_iso(),
            "sentBy": {"name": sent_by_name},
            "error": "" if ok else str(error or "")[:200],
        }
        entry_id = "sms-{}-{}".format(stamp, index)
        try:
            client.put("smsHistory/{}/{}".format(school_id, entry_id), row)
        except Exception as exc:  # ইতিহাস লিখতে না পারলেও জব থামবে না
            log("সতর্কতা: ইতিহাস লেখা যায়নি {}: {}".format(entry_id, exc))
            if ok:
                error = "history-write-failed"

        results.append({
            "to": to,
            "studentId": student_id,
            "ok": ok,
            "error": "" if ok else str(error or "")[:200],
            "segments": segments,
            "cost": 0,
        })

    # মাসের ব্যবহার — আগেরটা পড়ে তার উপর যোগ করা (ওয়েব অ্যাপের মতোই)।
    month = month_key()
    try:
        prev = client.get("smsUsage/{}/{}".format(school_id, month)) or {}
        if not isinstance(prev, dict):
            prev = {}
        client.put("smsUsage/{}/{}".format(school_id, month), {
            "sent": (int(prev.get("sent") or 0) + sent),
            "failed": (int(prev.get("failed") or 0) + failed),
            "segments": (int(prev.get("segments") or 0) + total_segments),
            "cost": round((float(prev.get("cost") or 0) + 0) * 100) / 100,
        })
    except Exception as exc:
        log("সতর্কতা: মাসের ব্যবহার লেখা যায়নি: {}".format(exc))

    # জবের স্ট্যাটাস — সব সফল হলে 'sent', কোনোটা ব্যর্থ হলে 'partial'।
    status = "sent" if failed == 0 else "partial"
    try:
        client.patch("smsQueue/{}/{}".format(school_id, job_id), {
            "status": status,
            "results": results,
            "sentAt": now_iso(),
            "updatedAt": now_iso(),
        })
    except Exception as exc:
        log("সতর্কতা: জবের স্ট্যাটাস লেখা যায়নি {}: {}".format(job_id, exc))

    log("জব {} শেষ: {} পাঠানো, {} ব্যর্থ, স্ট্যাটাস '{}'।".format(job_id, sent, failed, status))
    return {"sent": sent, "failed": failed, "segments": total_segments}


def heartbeat(client, school_id):
    """phoneGateway/{schoolId}/status — ফোন বেঁচে আছে জানান দেয়।"""
    try:
        client.put("phoneGateway/{}/status".format(school_id), {
            "lastSeen": now_iso(),
            "phone": "termux",
        })
    except Exception as exc:
        log("সতর্কতা: heartbeat লেখা যায়নি: {}".format(exc))


def poll_once(client, dry_run=False):
    """একবার কিউ পড়ে সময় হওয়া জবগুলো চালায়, তারপর heartbeat দেয়।"""
    school_id = client.school_id
    now = datetime.now(timezone.utc)
    try:
        queue = client.get("smsQueue/{}".format(school_id)) or {}
    except Exception as exc:
        log("কিউ পড়া যায়নি: {}".format(exc))
        if not dry_run:
            heartbeat(client, school_id)
        return 0
    if not isinstance(queue, dict):
        queue = {}

    due = [
        (job_id, job)
        for job_id, job in queue.items()
        if job_is_due(job, now)
    ]
    if due:
        log("সময় হওয়া জব: {}টি।".format(len(due)))
    for job_id, job in due:
        try:
            process_job(client, school_id, job_id, job, dry_run=dry_run)
        except Exception:
            # একটা জবের ত্রুটি যেন অন্য জব বা পরের পোল না থামায়।
            log("জব {}-এ ত্রুটি:\n{}".format(job_id, traceback.format_exc()))

    if not dry_run:
        heartbeat(client, school_id)
    return len(due)


# ----------------------------------------------------------------- সেটআপ ----

def _prompt(text):
    return input(text).strip()


def _prompt_secret(text):
    if sys.stdin.isatty():
        return getpass.getpass(text).strip()
    return input(text).strip()


def run_setup():
    print("=== ফোন SMS গেটওয়ে — প্রথমবারের সেটআপ ===")
    print("পাসওয়ার্ড কোথাও সংরক্ষণ করা হবে না — শুধু refresh_token থাকবে।")
    email = _prompt("ইমেইল (ওয়েব অ্যাপের লগইন ইমেইল): ")
    password = _prompt_secret("পাসওয়ার্ড: ")
    school_id = _prompt("বিদ্যালয়ের আইডি (যেমন gps1): ")
    db_url = _prompt("Firebase ডাটাবেস URL (যেমন https://xxx-default-rtdb.firebaseio.com): ")
    api_key = _prompt("Firebase Web API Key: ")
    if not all([email, password, school_id, db_url, api_key]):
        print("সব ঘর পূরণ করতে হবে।")
        return 2

    client = FirebaseClient({
        "school_id": school_id,
        "db_url": db_url,
        "api_key": api_key,
    })
    try:
        data = client.sign_in(email, password)
    except FirebaseError as exc:
        print("সাইন ইন ব্যর্থ: {}".format(exc))
        return 1
    save_config({
        "school_id": school_id,
        "db_url": db_url,
        "api_key": api_key,
        "refresh_token": data["refreshToken"],
        "email": email,
    })
    print("সাইন ইন হয়েছে ({})।".format(data.get("email") or email))
    # সংযোগ পরীক্ষা: কিউ পড়া যায় কি না।
    try:
        client.get("smsQueue/{}".format(school_id))
        print("ডাটাবেস সংযোগ ঠিক আছে।")
    except FirebaseError as exc:
        print("সতর্কতা: ডাটাবেস পড়া যায়নি: {}".format(exc))
        print("ডাটাবেসের নিয়ম (rules) ঠিক আছে কি না দেখুন, তবুও কনফিগ সংরক্ষিত হয়েছে।")
    print("সেটআপ শেষ। চালান: python phone_gateway.py")
    return 0


# ------------------------------------------------------------------- মূল ----

def main(argv):
    dry_run = "--dry-run" in argv
    once = "--once" in argv
    if "--setup" in argv:
        return run_setup()

    config = load_config()
    if not config:
        print("কনফিগ পাওয়া যায়নি। প্রথমে চালান: python phone_gateway.py --setup")
        return 2
    for key in ("school_id", "db_url", "api_key", "refresh_token"):
        if not str(config.get(key) or "").strip():
            print("কনফিগে '{}' খালি। আবার --setup চালান।".format(key))
            return 2

    client = FirebaseClient(config)
    log("ফোন SMS গেটওয়ে চালু — বিদ্যালয়: {}, পোল: প্রতি {} সেকেন্ড।{}".format(
        client.school_id, POLL_INTERVAL_SECONDS,
        " (DRY-RUN — কিছু পাঠানো হবে না)" if dry_run else "",
    ))
    try:
        client.ensure_token()
    except FirebaseError as exc:
        log("শুরুতে টোকেন নেওয়া যায়নি: {} — তবুও পোল চালিয়ে যাচ্ছি।".format(exc))

    if once:
        try:
            poll_once(client, dry_run=dry_run)
        except Exception:
            log("পোলে ত্রুটি:\n{}".format(traceback.format_exc()))
        return 0

    while True:
        try:
            poll_once(client, dry_run=dry_run)
        except Exception:
            # কখনো ক্র্যাশ করবে না — ত্রুটি লগ করে পরের পোল চালিয়ে যাবে।
            log("পোলে অপ্রত্যাশিত ত্রুটি:\n{}".format(traceback.format_exc()))
        try:
            time.sleep(POLL_INTERVAL_SECONDS)
        except KeyboardInterrupt:
            log("বন্ধ করা হয়েছে।")
            return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
