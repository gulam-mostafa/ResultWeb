import {
  readSchoolTeacher,
  readUserPointer,
  registerSchoolTeacher,
  restoreSoftRemovedTeacher,
  softRemoveTeacher,
  subscribeActiveSchoolTeachers,
  subscribeSchoolTeachers,
  updateTeacherAdmin,
  updateTeacherApprover,
  updateTeacherAssignments,
  updateTeacherProfile,
  updateTeacherStatus,
} from './centralSchoolStore.js';
import { safeRead } from './dbFallback.js';
import { dbPaths } from './dbPaths.js';

export function subscribeMembers(schoolId, callback, onStatus) {
  return subscribeSchoolTeachers(schoolId, callback, onStatus);
}

export function subscribeActiveMembers(schoolId, callback, onStatus) {
  return subscribeActiveSchoolTeachers(schoolId, callback, onStatus);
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
      isDeleted: row?.isDeleted === true,
      updatedAt: row?.updatedAt || '',
    }))
    .filter((row) => row.schoolId && !row.isDeleted);
}

export default {
  subscribeMembers,
  subscribeActiveMembers,
  readMember,
  readUserSchoolPointer,
  registerMember,
  setMemberStatus,
  setMemberApprover,
  setMemberAdmin,
  removeMember,
  restoreMember,
  updateMemberProfile,
  setMemberAssignments,
  listMemberSchools,
};