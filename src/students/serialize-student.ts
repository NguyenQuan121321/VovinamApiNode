import type { StudentProfile } from '@prisma/client';

export type CallerRole = string;

export type SerializableStudent = StudentProfile & {
  person?: { email: string | null } | null;
};

/**
 * Field-level serializer (plan 7.4): medical notes visible to all roles for
 * safety; address, email, phone, parent contacts, and emergency contacts are
 * hidden from instructors.
 */
export function serializeStudent(
  profile: SerializableStudent,
  callerRole: CallerRole,
  callerScopeLevel?: string,
): Record<string, unknown> {
  const base = {
    id: profile.id,
    studentCode: profile.studentCode ?? null,
    fullName: profile.fullName,
    dob: profile.dob,
    gender: profile.gender,
    currentBeltRankId: profile.currentBeltRankId,
    status: profile.status,
    joinedAt: profile.joinedAt,
    clubId: profile.clubId ?? null,
    provinceId: profile.provinceId ?? null,
  };
  if (callerScopeLevel === 'ASSIGNED' || callerRole === 'INSTRUCTOR') {
    // Instructors and ASSIGNED-scope staff see identity, belt and medical notes (plan 7.4) but no contacts.
    return { ...base, medicalNotes: profile.medicalNotes };
  }
  return {
    ...base,
    personId: profile.personId ?? null,
    email: profile.person?.email ?? null,
    phone: profile.phone,
    address: profile.address,
    parentName: profile.parentName ?? null,
    parentPhone: profile.parentPhone ?? null,
    emergencyContactName: profile.emergencyContactName,
    emergencyContactPhone: profile.emergencyContactPhone,
    medicalNotes: profile.medicalNotes,
    hasLinkedAccount: profile.userId !== null,
  };
}
