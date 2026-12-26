import {
  canActorApprove as canActorApproveStore,
  executePendingLeave as executePendingLeaveStore,
  isFullAdminTeacher,
  isPlatformOwnerActor,
  isSchoolAdminTeacher,
  isSoleAdmin as isSoleAdminStore,
  leaveSchool as leaveSchoolStore,
  readSchoolTeacher,
  readUserPointer,
  registerSchoolTeacher,
  removeTeacherRecord as removeTeacherRecordStore,
  restoreSoftRemovedTeacher,
  setTeacherSchoolAdmin as setTeacherSchoolAdminStore,
  softRemoveTeacher,
  subscribeActiveSchoolTeachers,
  subscribeSchoolTeacher,
  subscribeSchoolTeachers,
  syncApprovedMemberIndex,
  transferAssignments as transferAssignmentsStore,
  updateMemberLeaveIntent as updateMemberLeaveIntentStore,
  updateTeacherAdmin,
  updateTeacherApprover,
  updateTeacherAssignments,
  updateTeacherProfile,
  updateTeacherStatus,
  withdrawApplication as withdrawApplicationStore,
} from './centralSchoolStore.js';
import { safeRead } from './dbFallback.js';
import { dbPaths } from './dbPaths.js';

export function subscribeMembers(schoolId, callback, onStatus) {
  return subscribeSchoolTeachers(schoolId, callback, onStatus);
}

export function subscribeActiveMembers(schoolId, callback, onStatus) {
  return subscribeActiveSchoolTeachers(schoolId, callback, onStatus);
}

/** Live watch on ONE member record (own membership; pending-safe leaf read). */
export function subscribeOwnMember(schoolId, memberId, callback, onStatus) {
  return subscribeSchoolTeacher(schoolId, memberId, callback, onStatus);
}

/** Self-heal the approved-member index entry used by central-SMS rules. */
export async function syncOwnApprovedIndex(schoolId, uid, approved) {
  return syncApprovedMemberIndex(schoolId, uid, approved);
}

export async function readMember(schoolId, memberId) {
  return readSchoolTeacher(schoolId, memberId);
}

export async function readUserSchoolPointer(uid) {
  return readUserPointer(uid);
}

export async function registerMember(schoolId, member, options = {}) {
  return registerSchoolTeacher(schoolId, member, options);
}

export async function setMemberStatus(schoolId, memberId, status, actor = null) {
  return updateTeacherStatus(schoolId, memberId, status, actor);
}

export async function setMemberApprover(schoolId, memberId, canApprove, actor = null) {
  return updateTeacherApprover(schoolId, memberId, canApprove, actor);
}

export async function setMemberAdmin(schoolId, memberId, isAdmin, actor = null) {
  return updateTeacherAdmin(schoolId, memberId, isAdmin, actor);
}

/**
 * Appoint/remove a school admin — the single school-level concept
 * (no school-level co-admin tier; co-admin exists only at website
 * level as Super Co-Admin). makeAdmin: true = school admin
 * (isAdmin+canApprove), false = ordinary teacher (both cleared).
 * Actor must be a platform actor (Super Admin / Super Co-Admin) or a
 * school admin of the school; founder targets are platform-only; the
 * sole school admin cannot be removed (reason 'sole-admin').
 * Returns { ok, reason?, member?, isAdmin? }.
 */
export async function setTeacherSchoolAdmin(schoolId, uid, makeAdmin, actor = null) {
  return setTeacherSchoolAdminStore(schoolId, uid, makeAdmin, actor);
}

export { isFullAdminTeacher, isPlatformOwnerActor, isSchoolAdminTeacher };

export async function canActorApprove(schoolId, actor) {
  return canActorApproveStore(schoolId, actor);
}

export async function removeMember(schoolId, memberId, actor = null) {
  return softRemoveTeacher(schoolId, memberId, actor);
}

export async function restoreMember(schoolId, memberId, actor = null) {
  return restoreSoftRemovedTeacher(schoolId, memberId, actor);
}

export async function updateMemberProfile(schoolId, memberId, patch, actor = null) {
  return updateTeacherProfile(schoolId, memberId, patch, actor);
}

export async function setMemberAssignments(schoolId, memberId, assignments, actor = null) {
  return updateTeacherAssignments(schoolId, memberId, assignments, actor);
}

export async function isSoleAdmin(schoolId, memberId) {
  return isSoleAdminStore(schoolId, memberId);
}

export async function withdrawApplication(schoolId, memberId, actor = null) {
  return withdrawApplicationStore(schoolId, memberId, actor);
}

export async function leaveSchool(schoolId, memberId, actor = null, options = {}) {
  return leaveSchoolStore(schoolId, memberId, actor, options);
}

export async function updateMemberLeaveIntent(schoolId, memberId, intent = {}, actor = null) {
  return updateMemberLeaveIntentStore(schoolId, memberId, intent, actor);
}

export async function executePendingLeave(schoolId, memberId) {
  return executePendingLeaveStore(schoolId, memberId);
}

export async function transferAssignments(schoolId, fromUid, toUid, actor = null, options = {}) {
  return transferAssignmentsStore(schoolId, fromUid, toUid, actor, options);
}

export async function removeTeacherRecord(schoolId, memberId, actor = null) {
  return removeTeacherRecordStore(schoolId, memberId, actor);
}

/**
 * এই অ্যাকাউন্টের সদস্যতা আছে এমন বিদ্যালয়গুলো (`users/{uid}/schools`) —
 * "আমার বিদ্যালয়" তালিকা ও এক ক্লিকে অন্য বিদ্যালয়ে প্রবেশের জন্য।
 */
export async function listMemberSchools(uid) {
  if (!uid) return [];
  const value = await safeRead(dbPaths.userSchools(uid), {});
  const rows = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  return Object.entries(rows)
    .map(([schoolId, row]) => ({
      schoolId,
      name: row?.name || '',
      status: row?.status || '',
      isFounder: row?.isFounder === true,
      // School-admin-ness (legacy adminLevel tier ignored).
      isAdmin: row?.isFounder === true || row?.isAdmin === true
        || row?.canApprove === true,
      canApprove: row?.canApprove === true,
      isDeleted: row?.isDeleted === true,
      updatedAt: row?.updatedAt || '',
    }))
    .filter((row) => row.schoolId && !row.isDeleted);
}

export default {
  subscribeMembers,
  subscribeActiveMembers,
  subscribeOwnMember,
  syncOwnApprovedIndex,
  readMember,
  readUserSchoolPointer,
  registerMember,
  setMemberStatus,
  setMemberApprover,
  setMemberAdmin,
  setTeacherSchoolAdmin,
  canActorApprove,
  isFullAdminTeacher,
  isPlatformOwnerActor,
  isSchoolAdminTeacher,
  removeMember,
  restoreMember,
  updateMemberProfile,
  setMemberAssignments,
  listMemberSchools,
  isSoleAdmin,
  withdrawApplication,
  leaveSchool,
  updateMemberLeaveIntent,
  executePendingLeave,
  transferAssignments,
  removeTeacherRecord,
};