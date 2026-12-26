import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Briefcase, Home, Save, ShieldAlert, Trash2, UserRound } from 'lucide-react';
import { useAuth } from '../context/AuthContext.jsx';
import { useSchoolData } from '../context/SchoolDataContext.jsx';
import { CLASS_LEVELS, MEMBER_STATUS } from '../utils/constants.js';
import { useToast } from '../components/ui/Toast.jsx';
import { Badge, Card, EmptyState, SectionTitle } from '../components/ui/Primitives.jsx';
import Modal from '../components/ui/Modal.jsx';
import { Directory } from '../components/onboarding/AuthFormParts.jsx';
import {
  assignedSubjects,
  canTeacherEditSubject,
  deleteHomework,
  isSoleAdmin,
  listMemberSchools,
  normalizeAssignments,
  readMember,
  saveHomework,
  setMemberAssignments,
  subscribeClassHomework,
  subscribeMembers,
  subscribeSchools,
  updateMemberProfile,
  withdrawApplication,
} from '../services/database/index.js';
import TeacherAssignmentsEditor from '../components/teachers/TeacherAssignmentsEditor.jsx';
import OwnerBadge from '../components/admin/OwnerBadge.jsx';
import { isFullAdminMember } from '../utils/adminTier.js';
import TeacherSubjectMarksForm from '../components/teachers/TeacherSubjectMarksForm.jsx';

const STATUS_LABEL = {
  [MEMBER_STATUS.PENDING]: 'অপেক্ষমাণ',
  [MEMBER_STATUS.APPROVED]: 'অনুমোদিত',
  [MEMBER_STATUS.REJECTED]: 'বাতিল',
};
const STATUS_TONE = {
  [MEMBER_STATUS.PENDING]: 'amber',
  [MEMBER_STATUS.APPROVED]: 'green',
  [MEMBER_STATUS.REJECTED]: 'rose',
};

const EMPTY_PROFILE = { name: '', phone: '', designation: '', joiningDate: '', qualification: '', address: '' };

/** বাড়ির কাজ দেওয়ার তারিখ — সবসময় আজকের তারিখ (ঢাকা), বাংলায়। */
const formatHomeworkDate = (givenAt) => {
  if (!givenAt) return '';
  try {
    return new Intl.DateTimeFormat('bn-BD', {
      timeZone: 'Asia/Dhaka', day: 'numeric', month: 'long', year: 'numeric',
    }).format(new Date(givenAt));
  } catch {
    return String(givenAt).slice(0, 10);
  }
};

/**
 * শিক্ষকের বিস্তারিত — নামে ক্লিক করলে এখানে আসে।
 *
 * নিয়ম: যার প্রোফাইল, শুধু তিনিই এতে কাজ করতে পারবেন — এডিট, দায়িত্ব,
 * রেজাল্ট এন্ট্রি, বাড়ির কাজ — সবই নিজের। অন্য কেউ (অ্যাডমিনসহ) অন্যের
 * প্রোফাইলে এডিট/এন্ট্রি করতে পারবে না — তবে সব কিছু পড়তে পারবে।
 *
 * অংশগুলো:
 * ১. প্রোফাইল — নাম, মোবাইল, পদবি, যোগদানের তারিখ, যোগ্যতা, ঠিকানা (নিজে এডিট করে)।
 * ২. দায়িত্ব — "দায়িত্ব সেট করুন" বাটনে ক্লিক করলে পপআপে শ্রেণি-বিষয় বাছা যায়;
 *    পুরো এডিটর পাতায় খোলা থাকে না। সেভের পর রেজাল্ট এন্ট্রিতে শুধু বাছা বিষয়গুলোই আসে।
 * ৩. রেজাল্ট এন্ট্রি — শ্রেণি বেছে নিলে শুধু নিজের বিষয়গুলো আসে; গাঠনিক ও
 *    সামষ্টিক দুটোই লেখা যায়; নম্বর মূল রেজাল্টেই সংরক্ষণ হয়।
 * ৪. বাড়ির কাজ — নিজের শ্রেণি-বিষয়ে বাড়ির কাজ দেওয়া; শিক্ষার্থীর
 *    প্রোফাইলে দেখাবে পরে, ছাত্র-প্রোফাইলের কাজের সময়।
 *
 * নিজের পাতা হলে ("আমার প্রোফাইল") নিচে আরও থাকে —
 * "আমার বিদ্যালয়" (অন্য বিদ্যালয়ে প্রবেশ, বদলির আবেদন + বাতিল, নতুন বিদ্যালয় তৈরি)
 * এবং "অ্যাকাউন্ট ডিলিট করুন" (দায়িত্ব হস্তান্তর করে নিজের অ্যাকাউন্ট সম্পূর্ণ মোছা)।
 */
export default function TeacherDetailPage({ memberIdProp = null }) {
  const { memberId: paramId } = useParams();
  const memberId = memberIdProp ?? paramId;
  const navigate = useNavigate();
  const toast = useToast();
  const {
    user, signInTeacher, applyToSchool,
    registerTeacher, refreshMembership, deleteOwnAccount,
  } = useAuth();
  const { getStudentsOfClass, marks, setMark, getResultConfig, getSubjectEntry, viewYear, schoolRef } = useSchoolData();

  const schoolId = user?.schoolId || '';
  const isSelf = Boolean(memberId && user?.uid && memberId === user.uid);
  // নিজের প্রোফাইল ছাড়া অন্য কারো প্রোফাইলে এডিট/এন্ট্রি করা যায় না —
  // অ্যাডমিনসহ সবাই শুধু পড়তে পারে। এডিট, দায়িত্ব, এন্ট্রি, বাড়ির কাজ — সবই নিজের।
  const canManage = isSelf;

  const [member, setMember] = useState(null);
  const [loading, setLoading] = useState(true);
  const [profileForm, setProfileForm] = useState(EMPTY_PROFILE);
  const [editingProfile, setEditingProfile] = useState(false);
  const [savingProfile, setSavingProfile] = useState(false);
  const [assignmentsDraft, setAssignmentsDraft] = useState({});
  const [savingAssignments, setSavingAssignments] = useState(false);
  const [assignmentsModalOpen, setAssignmentsModalOpen] = useState(false);

  const loadMember = async () => {
    if (!schoolId || !memberId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const row = await readMember(schoolId, memberId);
      setMember(row ?? null);
      if (row) {
        setProfileForm({
          name: row.name || '',
          phone: row.phone || '',
          designation: row.designation || '',
          joiningDate: row.joiningDate || '',
          qualification: row.qualification || '',
          address: row.address || '',
        });
        setAssignmentsDraft(normalizeAssignments(row.assignments));
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadMember();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [schoolId, memberId]);

  // ---------- রেজাল্ট এন্ট্রি ----------
  // রেজাল্ট এন্ট্রিতে শুধু এই শিক্ষকের দায়িত্বের শ্রেণিগুলোই আসে — অ্যাডমিন
  // অন্যের প্রোফাইল দেখলেও এখানে ওই শিক্ষকের বিষয়গুলোই দেখবে, সব বিষয় নয়।
  const entryClasses = useMemo(() => CLASS_LEVELS.filter(
    (level) => assignedSubjects(member?.assignments, level.id).length > 0,
  ), [member]);
  const [entryClassId, setEntryClassId] = useState('');
  const [entrySubjectId, setEntrySubjectId] = useState('');
  const [entryTermId, setEntryTermId] = useState('term1');

  useEffect(() => {
    if (entryClasses.length && !entryClasses.some((level) => level.id === entryClassId)) {
      setEntryClassId(entryClasses[0].id);
    }
    if (!entryClasses.length) setEntryClassId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryClasses]);

  const entryConfig = entryClassId ? getResultConfig?.(entryClassId) : null;
  const entrySubjects = useMemo(() => {
    const all = Array.isArray(entryConfig?.subjects) ? entryConfig.subjects : [];
    const ids = assignedSubjects(member?.assignments, entryClassId);
    return all.filter((subject) => ids.includes(subject.id));
  }, [entryConfig, member, entryClassId]);

  useEffect(() => {
    if (entrySubjects.length && !entrySubjects.some((subject) => subject.id === entrySubjectId)) {
      setEntrySubjectId(entrySubjects[0].id);
    }
    if (!entrySubjects.length) setEntrySubjectId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entrySubjects]);

  const entryStudents = entryClassId ? (getStudentsOfClass?.(entryClassId) ?? []) : [];
  // নিজের দায়িত্ব নতুন করে সেভ করলে সেশনের পুরনো কপি নয়, নতুন রেকর্ডই মান্য।
  // অন্যের প্রোফাইলে এন্ট্রি একদমই বন্ধ — শুধু পড়া যাবে।
  const permissionUser = { ...(user ?? {}), assignments: member?.assignments };
  const entryDisabled = !entrySubjectId || !isSelf || !canTeacherEditSubject(permissionUser, entryClassId, entrySubjectId);

  // ---------- বাড়ির কাজ ----------
  const [hwClassId, setHwClassId] = useState('');
  const [hwSubjectId, setHwSubjectId] = useState('');
  const [hwList, setHwList] = useState([]);
  const [hwTitle, setHwTitle] = useState('');
  const [hwBody, setHwBody] = useState('');
  const [hwDueDate, setHwDueDate] = useState('');
  const [hwSaving, setHwSaving] = useState(false);

  useEffect(() => {
    if (entryClasses.length && !entryClasses.some((level) => level.id === hwClassId)) {
      setHwClassId(entryClasses[0].id);
    }
    if (!entryClasses.length) setHwClassId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entryClasses]);

  const hwConfig = hwClassId ? getResultConfig?.(hwClassId) : null;
  const hwSubjects = useMemo(() => {
    const all = Array.isArray(hwConfig?.subjects) ? hwConfig.subjects : [];
    const ids = assignedSubjects(member?.assignments, hwClassId);
    return all.filter((subject) => ids.includes(subject.id));
  }, [hwConfig, member, hwClassId]);

  useEffect(() => {
    if (hwSubjects.length && !hwSubjects.some((subject) => subject.id === hwSubjectId)) {
      setHwSubjectId(hwSubjects[0].id);
    }
    if (!hwSubjects.length) setHwSubjectId('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hwSubjects]);

  useEffect(() => {
    if (!schoolRef || !hwClassId) {
      setHwList([]);
      return undefined;
    }
    return subscribeClassHomework(schoolRef, viewYear, hwClassId, setHwList, () => {});
  }, [schoolRef, viewYear, hwClassId]);

  // ---------- আমার বিদ্যালয় (নিজের পাতায়) ----------
  const [mySchools, setMySchools] = useState([]);
  const [directory, setDirectory] = useState({
    divisionId: user?.divisionId || 'dhaka',
    districtId: user?.districtId || 'gazipur',
    upazilaId: user?.upazilaId || 'gazipur-sadar',
    schoolId: '',
  });
  const [transferSchools, setTransferSchools] = useState([]);
  const [addingSchool, setAddingSchool] = useState(false);
  const [newSchoolName, setNewSchoolName] = useState('');
  const [transferSaving, setTransferSaving] = useState(false);
  const [stayHere, setStayHere] = useState(true);
  const [deleteHere, setDeleteHere] = useState(false);
  const [soleAdminHere, setSoleAdminHere] = useState(false);
  const [withdrawingSchoolId, setWithdrawingSchoolId] = useState('');

  // অ্যাকাউন্ট ডিলিটের অংশ।
  const [approvedColleagues, setApprovedColleagues] = useState([]);
  const [soleAdminOther, setSoleAdminOther] = useState(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReplacementUid, setDeleteReplacementUid] = useState('');
  const [deleteTransferAdmin, setDeleteTransferAdmin] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    if (!isSelf || !user?.uid) return;
    listMemberSchools(user.uid).then(setMySchools).catch(() => setMySchools([]));
  }, [isSelf, user?.uid]);

  useEffect(() => {
    if (!isSelf || !directory.divisionId || !directory.districtId || !directory.upazilaId) {
      setTransferSchools([]);
      return undefined;
    }
    return subscribeSchools(directory, (records) => setTransferSchools(Array.isArray(records) ? records.filter(Boolean) : []), () => {});
  }, [isSelf, directory.divisionId, directory.districtId, directory.upazilaId]);

  // এই বিদ্যালয়ে একমাত্র অ্যাডমিন কি না — ছেড়ে যাওয়া ও ডিলিট, দুটোতেই লাগে।
  useEffect(() => {
    if (!isSelf || !schoolId || !user?.uid) { setSoleAdminHere(false); return; }
    let alive = true;
    isSoleAdmin(schoolId, user.uid).then((value) => { if (alive) setSoleAdminHere(Boolean(value)); }).catch(() => {});
    return () => { alive = false; };
  }, [isSelf, schoolId, user?.uid]);

  // ডিলিটের সময় দায়িত্ব হস্তান্তরের জন্য একই বিদ্যালয়ের অনুমোদিত শিক্ষকরা।
  useEffect(() => {
    if (!isSelf || !schoolId) return undefined;
    return subscribeMembers(schoolId, (rows) => {
      setApprovedColleagues((Array.isArray(rows) ? rows : []).filter((row) => row?.uid && row.uid !== user?.uid && row.status === MEMBER_STATUS.APPROVED && row.isDeleted !== true));
    }, () => {});
  }, [isSelf, schoolId, user?.uid]);

  // অন্য কোনো বিদ্যালয়ে একমাত্র অ্যাডমিন কি না (থাকলে ডিলিট আটকে যাবে)।
  useEffect(() => {
    if (!isSelf || !user?.uid) return;
    let alive = true;
    (async () => {
      for (const row of mySchools) {
        if (row.schoolId === schoolId || row.status !== MEMBER_STATUS.APPROVED) continue;
        if (await isSoleAdmin(row.schoolId, user.uid)) { if (alive) setSoleAdminOther(row); return; }
      }
      if (alive) setSoleAdminOther(null);
    })().catch(() => {});
    return () => { alive = false; };
  }, [isSelf, user?.uid, schoolId, mySchools]);

  if (loading) {
    return <Card><p className="p-6 text-center text-sm text-slate-500">লোড হচ্ছে…</p></Card>;
  }
  if (!schoolId) {
    return (
      <Card>
        <EmptyState icon={UserRound} title="বিদ্যালয় নির্বাচন করুন" message="শিক্ষকের বিস্তারিত দেখতে আগে একটি বিদ্যালয়ে প্রবেশ করুন।" />
      </Card>
    );
  }
  if (!member) {
    return (
      <Card>
        <EmptyState icon={UserRound} title="শিক্ষক পাওয়া যায়নি" message="এই বিদ্যালয়ে এই শিক্ষকের রেকর্ড নেই।" />
      </Card>
    );
  }

  const saveProfile = async () => {
    if (!profileForm.name.trim()) {
      toast.error('নাম লিখুন।');
      return;
    }
    setSavingProfile(true);
    const result = await updateMemberProfile(schoolId, memberId, profileForm, user);
    setSavingProfile(false);
    if (result?.synced === false) {
      toast.error('প্রোফাইল সংরক্ষণ হয়নি; আবার চেষ্টা করুন।');
      return;
    }
    toast.success('প্রোফাইল সংরক্ষণ হয়েছে');
    setEditingProfile(false);
    await loadMember();
    if (isSelf) refreshMembership?.();
  };

  const saveAssignments = async () => {
    setSavingAssignments(true);
    const result = await setMemberAssignments(schoolId, memberId, assignmentsDraft, user);
    setSavingAssignments(false);
    if (result?.synced === false) {
      toast.error('দায়িত্ব সংরক্ষণ হয়নি; আবার চেষ্টা করুন।');
      return false;
    }
    toast.success('দায়িত্ব সংরক্ষণ হয়েছে');
    await loadMember();
    if (isSelf) refreshMembership?.();
    return true;
  };

  // নাম বদলানো হয়েছে: আগের নামে সার্ভিসের saveHomework-এর সঙ্গে নাম মিলে
  // গিয়ে নিজেকেই ডাকত (অসীম পুনরাবৃত্তি) — বাড়ির কাজের বাটন কাজ করত না।
  const handleSaveHomework = async () => {
    if (!hwClassId || !hwSubjectId || !hwTitle.trim()) {
      toast.error('শ্রেণি, বিষয় ও শিরোনাম পূরণ করুন।');
      return;
    }
    setHwSaving(true);
    const result = await saveHomework(
      schoolRef, viewYear, hwClassId,
      { subjectId: hwSubjectId, title: hwTitle.trim(), body: hwBody.trim(), dueDate: hwDueDate },
      user,
    );
    setHwSaving(false);
    if (result?.synced === false) {
      toast.error('বাড়ির কাজ সংরক্ষণ হয়নি; আবার চেষ্টা করুন।');
      return;
    }
    toast.success('বাড়ির কাজ সংরক্ষণ হয়েছে');
    setHwTitle('');
    setHwBody('');
    setHwDueDate('');
  };

  const removeHomework = async (homeworkId) => {
    const result = await deleteHomework(schoolRef, viewYear, hwClassId, homeworkId);
    if (result?.synced === false) toast.error('মোছা যায়নি; আবার চেষ্টা করুন।');
    else toast.success('বাড়ির কাজ মোছা হয়েছে');
  };

  const handleTransferApply = async () => {
    const target = transferSchools.find((item) => item.id === directory.schoolId);
    if (!target) {
      toast.error('বিদ্যালয় নির্বাচন করুন।');
      return;
    }
    const alreadyPending = mySchools.some((row) => row.schoolId === target.id && row.status === MEMBER_STATUS.PENDING);
    if (alreadyPending) {
      toast.error('এই বিদ্যালয়ে আবেদন জমা আছে — বাতিল করতে চাইলে উপরের তালিকা থেকে বাতিল করুন।');
      return;
    }
    // এই বিদ্যালয়ে না থাকতে চাইলে — অনুমোদন পেয়ে নতুন বিদ্যালয়ে প্রথম
    // প্রবেশের সময় এখান থেকে সরে যাওয়া কার্যকর হবে। একমাত্র অ্যাডমিন হলে
    // সরে যাওয়া হয় না (তিনি এখানেও থেকে যান)।
    const leavingHere = !stayHere && !soleAdminHere;
    setTransferSaving(true);
    const result = await applyToSchool({
      school: target, uid: user.uid, email: user.email,
      name: member?.name, designation: member?.designation, phone: member?.phone,
      switchSession: false,
      leaveFromSchoolId: leavingHere ? schoolId : null,
      leaveDeleteActivities: leavingHere ? deleteHere : false,
    });
    setTransferSaving(false);
    if (result?.ok) {
      toast.success(leavingHere
        ? 'আবেদন পাঠানো হয়েছে — অনুমোদন পেয়ে নতুন বিদ্যালয়ে ঢুকলে এই বিদ্যালয় থেকে সরে যাবেন'
        : 'আবেদন পাঠানো হয়েছে — ওই বিদ্যালয়ের অ্যাডমিন অনুমোদন দিলে ঢুকতে পারবেন');
      const rows = await listMemberSchools(user.uid);
      setMySchools(rows);
    } else {
      toast.error(result?.message || 'আবেদন হয়নি।');
    }
  };

  const handleWithdrawApplication = async (row) => {
    if (!window.confirm(`"${row.name || row.schoolId}" বিদ্যালয়ে আপনার আবেদনটি বাতিল করবেন?`)) return;
    setWithdrawingSchoolId(row.schoolId);
    const result = await withdrawApplication(row.schoolId, user.uid, user);
    setWithdrawingSchoolId('');
    if (result?.ok) {
      toast.success('আবেদন বাতিল করা হয়েছে');
      setMySchools(await listMemberSchools(user.uid));
    } else {
      toast.error('আবেদন বাতিল হয়নি; আবার চেষ্টা করুন।');
    }
  };

  const handleCreateSchool = async () => {
    if (!newSchoolName.trim()) {
      toast.error('নতুন বিদ্যালয়ের নাম লিখুন।');
      return;
    }
    setTransferSaving(true);
    const result = await registerTeacher({
      school: { name: newSchoolName.trim() },
      name: member?.name, designation: member?.designation,
      location: directory, isNewSchool: true,
      uid: user.uid, email: user.email, phone: member?.phone,
    });
    setTransferSaving(false);
    if (result?.ok) {
      toast.success('নতুন বিদ্যালয় তৈরি হয়েছে — আপনি এর অ্যাডমিন');
      navigate(result.redirectTo || '/dashboard', { replace: true });
    } else {
      toast.error(result?.message || 'বিদ্যালয় তৈরি হয়নি।');
    }
  };

  const handleSwitchSchool = async (row) => {
    const result = await signInTeacher({ school: { id: row.schoolId, name: row.name }, uid: user.uid, email: user.email });
    if (result?.ok) navigate(result.redirectTo || '/dashboard', { replace: true });
    else toast.error(result?.message || 'প্রবেশ করা যায়নি।');
  };

  const handleDeleteAccount = async () => {
    if (!deletePassword) { toast.error('পাসওয়ার্ড লিখুন।'); return; }
    if (soleAdminHere && !deleteReplacementUid) { toast.error('একমাত্র অ্যাডমিন হিসেবে ডিলিট করতে হলে দায়িত্ব হস্তান্তর করতে হবে।'); return; }
    if (!window.confirm('আপনার অ্যাকাউন্ট স্থায়ীভাবে মুছে যাবে — নিশ্চিত তো?')) return;
    setDeletingAccount(true);
    const result = await deleteOwnAccount({
      replacementUid: deleteReplacementUid || null,
      transferAdmin: Boolean(deleteReplacementUid && (deleteTransferAdmin || soleAdminHere)),
      password: deletePassword,
    });
    setDeletingAccount(false);
    if (!result?.ok) {
      if (result?.reason === 'wrong-password') toast.error('পাসওয়ার্ড ভুল হয়েছে।');
      else if (result?.reason === 'sole-admin') toast.error(`"${result.schoolName || ''}" বিদ্যালয়ে আপনি একমাত্র অ্যাডমিন — আগে অন্য কাউকে অ্যাডমিন বানান।`);
      else if (result?.reason === 'transfer-failed') toast.error('দায়িত্ব হস্তান্তর হয়নি; আবার চেষ্টা করুন।');
      else if (result?.reason === 'archive-failed') toast.error('সংরক্ষণাগারে জমা হয়নি — ডিলিট করা হয়নি; আবার চেষ্টা করুন।');
      else toast.error('অ্যাকাউন্ট ডিলিট হয়নি; আবার চেষ্টা করুন।');
      return;
    }
    toast.success(result.authDeleted
      ? 'অ্যাকাউন্ট ডিলিট হয়েছে'
      : 'অ্যাকাউন্ট ডিলিট হয়েছে — সাইন-ইন অ্যাকাউন্ট মুছতে আবার লগইন করে চেষ্টা করুন');
    navigate('/', { replace: true });
  };

  const inputClass = 'w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800';
  const labelClass = 'mb-1 block text-xs font-bold text-slate-600 dark:text-slate-300';

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <Link to={isSelf ? '/dashboard' : '/teacher-management'} className="inline-flex items-center gap-1 text-xs font-bold text-brand-700 hover:underline">
        <ArrowLeft size={13} /> {isSelf ? 'ড্যাশবোর্ডে ফিরুন' : 'শিক্ষক ম্যানেজমেন্টে ফিরুন'}
      </Link>

      <Card>
        <div className="flex flex-wrap items-start justify-between gap-3 p-4">
          <div className="flex items-start gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-brand-700 text-lg font-black text-white">
              {String(member.name || 'শ').trim().slice(0, 1)}
            </span>
            <div>
              <h1 className="flex flex-wrap items-center gap-1.5 text-lg font-extrabold">
                {member.name}
                <OwnerBadge uid={member.uid || memberId} showSelf />
              </h1>
              <p className="text-sm text-slate-500">{member.designation || 'শিক্ষক'} · {isFullAdminMember(member) ? 'স্কুল অ্যাডমিন' : 'শিক্ষক'}</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Badge tone={STATUS_TONE[member.status] ?? 'slate'}>{STATUS_LABEL[member.status] ?? member.status}</Badge>
              </div>
            </div>
          </div>
          <div className="text-right text-xs leading-5 text-slate-500">
            {member.email ? <p>{member.email}</p> : null}
            {member.phone ? <p>{member.phone}</p> : null}
            {member.approvedByName ? <p>অনুমোদনকারী: {member.approvedByName}</p> : null}
          </div>
        </div>
      </Card>

      {/* ---------- প্রোফাইল ---------- */}
      <Card>
        <div className="p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <SectionTitle hint={isSelf ? 'নিজের প্রোফাইল' : ''}>প্রোফাইল</SectionTitle>
            {canManage && !editingProfile ? (
              <button type="button" onClick={() => setEditingProfile(true)} className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold hover:border-brand-400 dark:border-slate-600">
                এডিট করুন
              </button>
            ) : null}
          </div>
          {editingProfile ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className={labelClass}>নাম</label>
                <input className={inputClass} value={profileForm.name} onChange={(event) => setProfileForm((prev) => ({ ...prev, name: event.target.value }))} />
              </div>
              <div>
                <label className={labelClass}>মোবাইল</label>
                <input className={inputClass} value={profileForm.phone} onChange={(event) => setProfileForm((prev) => ({ ...prev, phone: event.target.value }))} placeholder="০১XXXXXXXXX" />
              </div>
              <div>
                <label className={labelClass}>পদবি</label>
                <input className={inputClass} value={profileForm.designation} onChange={(event) => setProfileForm((prev) => ({ ...prev, designation: event.target.value }))} />
              </div>
              <div>
                <label className={labelClass}>যোগদানের তারিখ</label>
                <input type="date" className={inputClass} value={profileForm.joiningDate} onChange={(event) => setProfileForm((prev) => ({ ...prev, joiningDate: event.target.value }))} />
              </div>
              <div>
                <label className={labelClass}>শিক্ষাগত যোগ্যতা</label>
                <input className={inputClass} value={profileForm.qualification} onChange={(event) => setProfileForm((prev) => ({ ...prev, qualification: event.target.value }))} placeholder="যেমন: বিএড, এমএ" />
              </div>
              <div>
                <label className={labelClass}>ঠিকানা</label>
                <input className={inputClass} value={profileForm.address} onChange={(event) => setProfileForm((prev) => ({ ...prev, address: event.target.value }))} />
              </div>
              <div className="flex gap-2 sm:col-span-2">
                <button type="button" disabled={savingProfile} onClick={saveProfile} className="inline-flex items-center gap-1 rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800 disabled:opacity-50">
                  <Save size={14} /> {savingProfile ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}
                </button>
                <button type="button" onClick={() => { setEditingProfile(false); setProfileForm({ name: member.name || '', phone: member.phone || '', designation: member.designation || '', joiningDate: member.joiningDate || '', qualification: member.qualification || '', address: member.address || '' }); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold dark:border-slate-600">
                  বাতিল
                </button>
              </div>
            </div>
          ) : (
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
              <div className="flex justify-between border-b border-slate-100 py-1.5 dark:border-slate-800"><dt className="text-slate-500">মোবাইল</dt><dd className="font-semibold">{member.phone || '—'}</dd></div>
              <div className="flex justify-between border-b border-slate-100 py-1.5 dark:border-slate-800"><dt className="text-slate-500">যোগদানের তারিখ</dt><dd className="font-semibold">{member.joiningDate || '—'}</dd></div>
              <div className="flex justify-between border-b border-slate-100 py-1.5 dark:border-slate-800"><dt className="text-slate-500">শিক্ষাগত যোগ্যতা</dt><dd className="font-semibold">{member.qualification || '—'}</dd></div>
              <div className="flex justify-between border-b border-slate-100 py-1.5 dark:border-slate-800"><dt className="text-slate-500">ঠিকানা</dt><dd className="font-semibold">{member.address || '—'}</dd></div>
            </dl>
          )}
        </div>
      </Card>

      {/* ---------- দায়িত্ব ---------- */}
      <Card>
        <div className="p-4">
          <SectionTitle hint="যে শ্রেণির যে বিষয় নেন">শ্রেণি ও বিষয়ের দায়িত্ব</SectionTitle>
          <p className="text-sm text-slate-700 dark:text-slate-300">
            {(Object.keys(normalizeAssignments(member.assignments)).map((classId) => {
              const level = CLASS_LEVELS.find((item) => item.id === classId);
              const subjectIds = assignedSubjects(member.assignments, classId);
              const names = (getResultConfig?.(classId)?.subjects ?? []).filter((subject) => subjectIds.includes(subject.id)).map((subject) => subject.name);
              return `${level?.name ?? classId}: ${names.join(', ') || '—'}`;
            }).join(' • ')) || 'কোনো দায়িত্ব সেভ করা নেই।'}
          </p>
          {isSelf ? (
            <button type="button" onClick={() => { setAssignmentsDraft(normalizeAssignments(member.assignments)); setAssignmentsModalOpen(true); }} className="mt-3 rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800">
              দায়িত্ব সেট করুন
            </button>
          ) : (
            <p className="mt-2 text-xs text-slate-500">দায়িত্ব বদলাতে পারে শুধু এই শিক্ষক নিজে।</p>
          )}
        </div>
      </Card>

      {/* ---------- রেজাল্ট এন্ট্রি ---------- */}
      {member.status === MEMBER_STATUS.APPROVED ? (
        <Card>
          <div className="p-4">
            <SectionTitle hint={`${viewYear} সালের রেজাল্ট — মূল রেজাল্টেই সংরক্ষণ হবে`}>রেজাল্ট এন্ট্রি</SectionTitle>
            {entryClasses.length === 0 ? (
              <p className="text-sm text-slate-500">কোনো শ্রেণির দায়িত্ব সেভ করা নেই — উপরে দায়িত্ব বেছে সংরক্ষণ করুন।</p>
            ) : (
              <>
                <div className="mb-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>শ্রেণি</label>
                    <select className={inputClass} value={entryClassId} onChange={(event) => setEntryClassId(event.target.value)}>
                      {entryClasses.map((level) => (
                        <option key={level.id} value={level.id}>{level.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>বিষয়</label>
                    <select className={inputClass} value={entrySubjectId} onChange={(event) => setEntrySubjectId(event.target.value)}>
                      {entrySubjects.map((subject) => (
                        <option key={subject.id} value={subject.id}>{subject.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {entrySubjectId ? (
                  <TeacherSubjectMarksForm
                    subjectId={entrySubjectId}
                    termId={entryTermId}
                    onTermIdChange={setEntryTermId}
                    students={entryStudents}
                    marks={marks}
                    setMark={setMark}
                    config={entryConfig}
                    disabled={entryDisabled}
                    getSubjectEntry={getSubjectEntry}
                    canEditSubject={(subjectId, sectionId) => canTeacherEditSubject(permissionUser, entryClassId, subjectId, sectionId)}
                  />
                ) : (
                  <p className="text-sm text-slate-500">এই শ্রেণিতে কোনো বিষয়ের দায়িত্ব নেই।</p>
                )}
                {isSelf ? (
                  <p className="mt-2 text-xs text-slate-500">
                    চাইলে মেইন রেজাল্ট পাতায় গিয়েও সরাসরি এন্ট্রি দিতে পারবেন — সেখানেও শুধু নিজের বিষয়ের ঘরেই লিখতে পারবেন।
                    {' '}<Link to="/results" className="font-bold text-brand-700 hover:underline">মেইন রেজাল্ট →</Link>
                  </p>
                ) : (
                  <p className="mt-2 text-xs text-slate-500">এই শিক্ষকের দায়িত্বের বিষয়গুলো দেখছেন — এডিট করতে পারবেন শুধু তিনি নিজে।</p>
                )}
              </>
            )}
          </div>
        </Card>
      ) : null}

      {/* ---------- বাড়ির কাজ ---------- */}
      {member.status === MEMBER_STATUS.APPROVED ? (
        <Card>
          <div className="p-4">
            <SectionTitle hint="শিক্ষার্থীর প্রোফাইলে দেখাবে পরে">বাড়ির কাজ</SectionTitle>
            {entryClasses.length === 0 ? (
              <p className="text-sm text-slate-500">কোনো শ্রেণির দায়িত্ব সেভ করা নেই — উপরে দায়িত্ব বেছে সংরক্ষণ করুন।</p>
            ) : (
              <>
                <div className="mb-3 grid gap-3 sm:grid-cols-2">
                  <div>
                    <label className={labelClass}>শ্রেণি</label>
                    <select className={inputClass} value={hwClassId} onChange={(event) => setHwClassId(event.target.value)}>
                      {entryClasses.map((level) => (
                        <option key={level.id} value={level.id}>{level.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className={labelClass}>বিষয়</label>
                    <select className={inputClass} value={hwSubjectId} onChange={(event) => setHwSubjectId(event.target.value)}>
                      {hwSubjects.map((subject) => (
                        <option key={subject.id} value={subject.id}>{subject.name}</option>
                      ))}
                    </select>
                  </div>
                </div>
                {canManage ? (
                  <div className="mb-4 space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                    <input className={inputClass} value={hwTitle} onChange={(event) => setHwTitle(event.target.value)} placeholder="বাড়ির কাজের শিরোনাম" />
                    <textarea className={inputClass} rows={3} value={hwBody} onChange={(event) => setHwBody(event.target.value)} placeholder="বিবরণ লিখুন…" />
                    <div className="flex flex-wrap items-end gap-2">
                      <div>
                        <label className={labelClass}>জমা দেওয়ার তারিখ (ঐচ্ছিক)</label>
                        <input type="date" className={inputClass} value={hwDueDate} onChange={(event) => setHwDueDate(event.target.value)} />
                      </div>
                      <button type="button" disabled={hwSaving || !hwTitle.trim()} onClick={handleSaveHomework} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800 disabled:opacity-50">
                        {hwSaving ? 'সংরক্ষণ হচ্ছে…' : 'বাড়ির কাজ দিন'}
                      </button>
                    </div>
                  </div>
                ) : null}
                {hwList.length === 0 ? (
                  <p className="text-sm text-slate-500">এই শ্রেণিতে এখনো কোনো বাড়ির কাজ দেওয়া হয়নি।</p>
                ) : (
                  <ul className="space-y-2">
                    {hwList.map((item) => {
                      const subjectName = (hwConfig?.subjects ?? []).find((subject) => subject.id === item.subjectId)?.name || '';
                      const canDelete = isSelf && item.givenBy?.uid === user?.uid;
                      return (
                        <li key={item.id} className="rounded-xl border border-slate-200 p-3 dark:border-slate-700">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <p className="text-sm font-bold">{item.title}</p>
                              <p className="mt-0.5 text-xs text-slate-500">
                                {subjectName}{item.givenBy?.name ? ` • দিয়েছেন: ${item.givenBy.name}` : ''}{formatHomeworkDate(item.givenAt) ? ` • দেওয়া: ${formatHomeworkDate(item.givenAt)}` : ''}{item.dueDate ? ` • জমা: ${item.dueDate}` : ''}
                              </p>
                            </div>
                            {canDelete ? (
                              <button type="button" aria-label="বাড়ির কাজ মুছুন" onClick={() => removeHomework(item.id)} className="rounded-lg p-1.5 text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40">
                                <Trash2 size={15} />
                              </button>
                            ) : null}
                          </div>
                          {item.body ? <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-slate-700 dark:text-slate-300">{item.body}</p> : null}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </>
            )}
          </div>
        </Card>
      ) : null}

      {/* ---------- আমার বিদ্যালয় (নিজের পাতায়) ---------- */}
      {isSelf ? (
        <Card>
          <div className="p-4">
            <SectionTitle hint="এক অ্যাকাউন্টে অনেক বিদ্যালয়">আমার বিদ্যালয়</SectionTitle>
            <ul className="space-y-2">
              {mySchools.map((row) => {
                const isCurrent = row.schoolId === schoolId;
                return (
                  <li key={row.schoolId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 dark:border-slate-700">
                    <div>
                      <p className="text-sm font-bold">{row.name || row.schoolId}</p>
                      <p className="text-xs text-slate-500">
                        {row.status === MEMBER_STATUS.APPROVED ? 'অনুমোদিত' : row.status === MEMBER_STATUS.PENDING ? 'অনুমোদনের অপেক্ষায়' : 'বাতিল'}
                      </p>
                    </div>
                    {isCurrent ? (
                      <Badge tone="green">বর্তমান বিদ্যালয়</Badge>
                    ) : row.status === MEMBER_STATUS.APPROVED ? (
                      <button type="button" onClick={() => handleSwitchSchool(row)} className="rounded-lg bg-brand-700 px-3 py-1.5 text-xs font-bold text-white hover:bg-brand-800">
                        প্রবেশ করুন
                      </button>
                    ) : row.status === MEMBER_STATUS.PENDING ? (
                      <button type="button" disabled={withdrawingSchoolId === row.schoolId} onClick={() => handleWithdrawApplication(row)} className="rounded-lg border border-rose-300 px-3 py-1.5 text-xs font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300">
                        {withdrawingSchoolId === row.schoolId ? 'বাতিল হচ্ছে…' : 'আবেদন বাতিল করুন'}
                      </button>
                    ) : null}
                  </li>
                );
              })}
              {mySchools.length === 0 ? <li className="text-sm text-slate-500">কোনো বিদ্যালয়ের সদস্যতা পাওয়া যায়নি।</li> : null}
            </ul>
            <div className="mt-4 rounded-xl border border-slate-200 p-3 dark:border-slate-700">
              <p className="flex items-center gap-1.5 text-sm font-bold"><Briefcase size={15} /> অন্য বিদ্যালয়ে যাওয়া / বদলি</p>
              <p className="mt-1 text-xs leading-5 text-slate-500">
                বিভাগ, জেলা, উপজেলা ও বিদ্যালয় বেছে আবেদন করুন — ওই বিদ্যালয়ের অ্যাডমিন অনুমোদন দিলেই সেখানে ঢুকতে পারবেন। নতুন অ্যাকাউন্ট খুলতে হবে না।
              </p>
              <div className="mt-3">
                <Directory
                  value={directory}
                  onChange={setDirectory}
                  schools={transferSchools}
                  allowAdd
                  adding={addingSchool}
                  onAdd={() => setAddingSchool(true)}
                  newName={newSchoolName}
                  setNewName={setNewSchoolName}
                />
              </div>
              <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
                <input type="checkbox" checked={stayHere} onChange={(event) => setStayHere(event.target.checked)} className="mt-0.5 h-4 w-4 accent-brand-700" />
                <span>এই বিদ্যালয়েও থাকতে চাই — দুটো বিদ্যালয়েই কাজ করব</span>
              </label>
              {!stayHere && soleAdminHere ? (
                <p className="mt-2 rounded-lg bg-amber-50 p-2.5 text-xs leading-5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                  এই বিদ্যালয়ে আর কোনো অ্যাডমিন নেই — তাই অনুমোদনের পরেও আপনি এখানে কার্যক্রম চালিয়ে যাবেন। টিক দেওয়ার দরকার নেই।
                </p>
              ) : !stayHere ? (
                <>
                  <p className="mt-2 rounded-lg bg-rose-50 p-2.5 text-xs leading-5 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                    সতর্কতা: অনুমোদন পেয়ে নতুন বিদ্যালয়ে প্রবেশ করলেই আপনি এই বিদ্যালয় ছেড়ে যাচ্ছেন — এখানকার সদস্যতা শেষ হয়ে যাবে (অ্যাডমিন চাইলে পরে ফিরিয়ে আনতে পারবে)।
                  </p>
                  <label className="mt-2 flex cursor-pointer items-start gap-2 text-sm">
                    <input type="checkbox" checked={deleteHere} onChange={(event) => setDeleteHere(event.target.checked)} className="mt-0.5 h-4 w-4 accent-rose-600" />
                    <span>এই বিদ্যালয়ের সদস্যতা সম্পূর্ণ মুছে দিন (ফেরানো যাবে না)</span>
                  </label>
                </>
              ) : null}
              <div className="mt-3 flex flex-wrap gap-2">
                {addingSchool ? (
                  <button type="button" disabled={transferSaving || !newSchoolName.trim()} onClick={handleCreateSchool} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800 disabled:opacity-50">
                    {transferSaving ? 'তৈরি হচ্ছে…' : 'নতুন বিদ্যালয় তৈরি করে অ্যাডমিন হোন'}
                  </button>
                ) : (
                  <button type="button" disabled={transferSaving || !directory.schoolId} onClick={handleTransferApply} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800 disabled:opacity-50">
                    {transferSaving ? 'আবেদন পাঠানো হচ্ছে…' : 'এই বিদ্যালয়ে আবেদন করুন'}
                  </button>
                )}
                {addingSchool ? (
                  <button type="button" onClick={() => { setAddingSchool(false); setNewSchoolName(''); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold dark:border-slate-600">
                    বাতিল
                  </button>
                ) : null}
              </div>
              <p className="mt-2 text-xs text-slate-500">
                কাঙ্ক্ষিত বিদ্যালয়ের অ্যাকাউন্ট না থাকলে "নতুন বিদ্যালয় যোগ করুন" থেকে নিজেই তৈরি করে অ্যাডমিন হয়ে যেতে পারবেন — কোনো অনুমোদন লাগবে না।
              </p>
            </div>
          </div>
        </Card>
      ) : null}

      {/* ---------- অ্যাকাউন্ট ডিলিট করুন (নিজের পাতায়) ---------- */}
      {isSelf ? (
        <Card>
          <div className="p-4">
            <SectionTitle hint="স্থায়ী — ফেরানো যায় না">অ্যাকাউন্ট ডিলিট করুন</SectionTitle>
            <p className="text-sm leading-6 text-slate-600 dark:text-slate-300">
              চাকরি ছেড়ে দিলে নিজের অ্যাকাউন্ট সম্পূর্ণ মুছে ফেলতে পারবেন। আপনার সব তথ্য Firebase-এর <strong>ডিলিট ইউজার</strong> সংরক্ষণাগারে জমা থাকবে; মূল জায়গা থেকে মুছে যাবে এবং Firebase সাইন-ইন থেকেও রিমুভ হয়ে যাবে। পরে চাইলে নতুন করে অ্যাকাউন্ট খুলতে পারবেন — পুরনো ডাটার সঙ্গে কোনো সম্পর্ক থাকবে না।
            </p>
            {soleAdminOther ? (
              <p className="mt-3 rounded-lg bg-rose-50 p-2.5 text-xs leading-5 text-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                "{soleAdminOther.name || soleAdminOther.schoolId}" বিদ্যালয়ে আপনি একমাত্র অ্যাডমিন — আগে সেখানে অন্য কাউকে অ্যাডমিন বানান, তারপর অ্যাকাউন্ট ডিলিট করতে পারবেন।
              </p>
            ) : null}
            {!deleteOpen ? (
              <button type="button" disabled={Boolean(soleAdminOther)} onClick={() => setDeleteOpen(true)} className="mt-3 inline-flex items-center gap-1 rounded-lg border border-rose-300 px-4 py-2 text-sm font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-800 dark:text-rose-300">
                <Trash2 size={14} /> অ্যাকাউন্ট ডিলিট করুন
              </button>
            ) : (
              <div className="mt-3 space-y-3 rounded-xl border border-rose-200 p-3 dark:border-rose-800">
                <p className="flex items-center gap-1.5 text-xs font-bold text-rose-700 dark:text-rose-300"><ShieldAlert size={14} /> এই কাজটি স্থায়ী। নিশ্চিত হয়ে পাসওয়ার্ড দিয়ে ডিলিট করুন।</p>
                <div>
                  <label className={labelClass}>দায়িত্ব হস্তান্তর করবেন যাকে (ঐচ্ছিক — নতুন শিক্ষক এলে)</label>
                  <select className={inputClass} value={deleteReplacementUid} onChange={(event) => { setDeleteReplacementUid(event.target.value); if (!event.target.value) setDeleteTransferAdmin(false); }}>
                    <option value="">কাউকে হস্তান্তর করব না</option>
                    {approvedColleagues.map((row) => (
                      <option key={row.uid} value={row.uid}>{row.name || row.uid}{row.designation ? ` — ${row.designation}` : ''}</option>
                    ))}
                  </select>
                </div>
                {deleteReplacementUid ? (
                  <label className="flex cursor-pointer items-start gap-2 text-sm">
                    <input type="checkbox" checked={deleteTransferAdmin || soleAdminHere} disabled={soleAdminHere} onChange={(event) => setDeleteTransferAdmin(event.target.checked)} className="mt-0.5 h-4 w-4 accent-rose-600" />
                    <span>অ্যাডমিনের দায়িত্বও হস্তান্তর করুন{soleAdminHere ? ' (আপনি একমাত্র অ্যাডমিন — বাধ্যতামূলক)' : ''}</span>
                  </label>
                ) : null}
                {soleAdminHere && !deleteReplacementUid ? (
                  <p className="rounded-lg bg-amber-50 p-2.5 text-xs leading-5 text-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                    আপনি এই বিদ্যালয়ের একমাত্র অ্যাডমিন — ডিলিট করতে হলে উপরে একজন শিক্ষক বেছে দায়িত্ব হস্তান্তর করতে হবে।
                  </p>
                ) : null}
                <div>
                  <label className={labelClass}>আপনার পাসওয়ার্ড (নিশ্চিত করতে)</label>
                  <input type="password" className={inputClass} value={deletePassword} onChange={(event) => setDeletePassword(event.target.value)} placeholder="লগইনের পাসওয়ার্ড" autoComplete="current-password" />
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={deletingAccount || !deletePassword || (soleAdminHere && !deleteReplacementUid)} onClick={handleDeleteAccount} className="rounded-lg bg-rose-600 px-4 py-2 text-sm font-bold text-white hover:bg-rose-700 disabled:opacity-50">
                    {deletingAccount ? 'ডিলিট হচ্ছে…' : 'হ্যাঁ, স্থায়ীভাবে ডিলিট করুন'}
                  </button>
                  <button type="button" onClick={() => { setDeleteOpen(false); setDeletePassword(''); }} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold dark:border-slate-600">
                    বাতিল
                  </button>
                </div>
              </div>
            )}
          </div>
        </Card>
      ) : null}

      {/* দায়িত্ব সেট করার পপআপ — পুরো এডিটর পাতায় খোলা থাকে না। */}
      <Modal
        open={assignmentsModalOpen}
        onClose={() => setAssignmentsModalOpen(false)}
        title="শ্রেণি ও বিষয়ের দায়িত্ব"
        subtitle="যে শ্রেণির যে বিষয় নেন, সেটা বেছে সংরক্ষণ করুন — রেজাল্ট এন্ট্রিতে শুধু এই বিষয়গুলোই আসবে।"
        size="lg"
        footer={(
          <>
            <button type="button" onClick={() => setAssignmentsModalOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-bold dark:border-slate-600">
              বাতিল
            </button>
            <button type="button" disabled={savingAssignments} onClick={async () => { if (await saveAssignments()) setAssignmentsModalOpen(false); }} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-bold text-white hover:bg-brand-800 disabled:opacity-50">
              {savingAssignments ? 'সংরক্ষণ হচ্ছে…' : 'সংরক্ষণ করুন'}
            </button>
          </>
        )}
      >
        <TeacherAssignmentsEditor assignments={assignmentsDraft} onChange={setAssignmentsDraft} getResultConfig={getResultConfig} />
      </Modal>

      <p className="flex items-center gap-1.5 text-xs text-slate-400">
        <Home size={12} /> এই পাতার সব তথ্য মূল ডাটাবেসেই সংরক্ষণ হয়।
      </p>
    </div>
  );
}
