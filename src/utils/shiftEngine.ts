import { addDays, format, parseISO } from 'date-fns';

export type ShiftCode = 'E' | 'N' | 'W' | 'Y1' | 'Y2';
export type ActualShiftCode = ShiftCode | 'OFF';
export type LeaveType = 'E' | 'NW';
export type BlockedOffShift = 'Y1' | 'Y2';

export interface Profile {
  id: string;
  email: string;
  name: string;
  role: 'admin' | 'member';
  cycle_order: number | null; // 1: E, 2: Y2, 3: Y1, 4: W, 5: N (기준일 기준)
}

export interface ScheduleRow {
  id?: number;
  work_date: string; // 'YYYY-MM-DD'
  user_id: string;
  original_shift: ShiftCode;
  actual_shift: ActualShiftCode;
  is_sub: boolean;
}

export interface UnavailableSubRow {
  id?: number;
  work_date: string; // 'YYYY-MM-DD'
  user_id: string;
  blocked_shift: BlockedOffShift; // 'Y1' | 'Y2'
  reason?: string;
}

export interface LeaveRequestRow {
  id?: number;
  user_id: string;
  start_date: string; // 'YYYY-MM-DD'
  leave_type: LeaveType;
  sub_user_1: string | null;
  sub_user_2: string | null;
  status: 'approved' | 'cancelled';
}

export type LeaveBlockReasonCode =
  | 'INVALID_APPLICANT'
  | 'MISSING_SCHEDULE'
  | 'WRONG_SHIFT'
  | 'NO_SUB_FOR_E'
  | 'NO_SUB_FOR_NW_1ST'
  | 'NO_SUB_FOR_NW_2ND_CHAIN'
  | 'SELF_ASSIGN_CONFLICT';

export interface LeavePreviewResult {
  canApply: boolean;
  errorCode?: LeaveBlockReasonCode;
  reason?: string;
  subUser1: Profile | null; // E 대근자 또는 NW 1차 대근자(D일 N, D+1일 W)
  subUser2: Profile | null; // NW 2차 연쇄 E 대근자(D+1일 E)
  affectedDates: string[];
  summaryLines: string[];
  requiresManualOverride?: boolean;
}

export function getCycleShiftForDay(cycleOrder: number, dayIndex: number): ShiftCode {
  const baseMap: Record<number, number> = {
    1: 0, // E
    2: 4, // Y2
    3: 3, // Y1
    4: 2, // W
    5: 1, // N
  };
  const startPos = baseMap[cycleOrder] ?? 0;
  const currentPos = (((startPos + dayIndex) % 5) + 5) % 5;
  const order: ShiftCode[] = ['E', 'N', 'W', 'Y1', 'Y2'];
  return order[currentPos];
}

export function generateSixMonthSchedules(
  profiles: Profile[],
  startDateStr: string,
  months = 6,
  bufferDays = 7
): ScheduleRow[] {
  const validProfiles = profiles
    .filter((p) => p.cycle_order !== null && p.cycle_order >= 1 && p.cycle_order <= 5)
    .sort((a, b) => (a.cycle_order ?? 99) - (b.cycle_order ?? 99));

  if (validProfiles.length !== 5) {
    throw new Error(
      `사이클 순서(1~5)가 지정된 근무자가 5명이어야 합니다. (현재 ${validProfiles.length}명)`
    );
  }

  const startDate = parseISO(startDateStr);
  const exactEndDate = addDays(
    new Date(startDate.getFullYear(), startDate.getMonth() + months, startDate.getDate()),
    bufferDays
  );

  const rows: ScheduleRow[] = [];
  let dayIndex = 0;
  let cursor = startDate;

  while (cursor <= exactEndDate) {
    const workDateStr = format(cursor, 'yyyy-MM-dd');
    for (const member of validProfiles) {
      const shift = getCycleShiftForDay(member.cycle_order!, dayIndex);
      rows.push({
        work_date: workDateStr,
        user_id: member.id,
        original_shift: shift,
        actual_shift: shift,
        is_sub: false,
      });
    }
    dayIndex += 1;
    cursor = addDays(startDate, dayIndex);
  }

  return rows;
}

function getDaySchedules(schedules: ScheduleRow[], dateStr: string): ScheduleRow[] {
  return schedules.filter((s) => s.work_date === dateStr);
}

function isSubBlocked(
  unavailableSubs: UnavailableSubRow[],
  dateStr: string,
  userId: string,
  targetOffShift: BlockedOffShift
): boolean {
  return unavailableSubs.some(
    (u) =>
      u.work_date === dateStr &&
      u.user_id === userId &&
      u.blocked_shift === targetOffShift
  );
}

function findAvailableSubByShift(
  daySchedules: ScheduleRow[],
  profilesMap: Map<string, Profile>,
  unavailableSubs: UnavailableSubRow[],
  dateStr: string,
  targetShift: BlockedOffShift,
  excludeUserIds: Set<string> = new Set()
): { candidate: Profile | null; blockedByRuleCount: number } {
  let blockedByRuleCount = 0;

  const matchingRows = daySchedules.filter(
    (s) =>
      !excludeUserIds.has(s.user_id) &&
      ((s.original_shift === targetShift && s.actual_shift === targetShift) ||
        s.actual_shift === targetShift)
  );

  for (const row of matchingRows) {
    if (isSubBlocked(unavailableSubs, dateStr, row.user_id, targetShift)) {
      blockedByRuleCount += 1;
      continue;
    }
    if (row.is_sub) {
      continue;
    }
    const profile = profilesMap.get(row.user_id);
    if (profile) {
      return { candidate: profile, blockedByRuleCount };
    }
  }

  return { candidate: null, blockedByRuleCount };
}

export function calculateLeaveAndSubs(
  schedules: ScheduleRow[],
  profiles: Profile[],
  applicantId: string,
  startDateStr: string,
  leaveType: LeaveType,
  unavailableSubs: UnavailableSubRow[] = []
): LeavePreviewResult {
  const profilesMap = new Map(profiles.map((p) => [p.id, p]));
  const applicant = profilesMap.get(applicantId);
  if (!applicant) {
    return {
      canApply: false,
      errorCode: 'INVALID_APPLICANT',
      reason: '신청자 정보를 찾을 수 없습니다.',
      subUser1: null,
      subUser2: null,
      affectedDates: [],
      summaryLines: [],
    };
  }

  const d0 = startDateStr;
  const d1 = format(addDays(parseISO(startDateStr), 1), 'yyyy-MM-dd');

  const day0List = getDaySchedules(schedules, d0);
  const day1List = getDaySchedules(schedules, d1);

  if (day0List.length === 0) {
    return {
      canApply: false,
      errorCode: 'MISSING_SCHEDULE',
      reason: `${d0} 날짜의 근무표가 아직 생성되지 않았습니다.`,
      subUser1: null,
      subUser2: null,
      affectedDates: [],
      summaryLines: [],
    };
  }

  const applicantDay0 = day0List.find((s) => s.user_id === applicantId);
  if (!applicantDay0) {
    return {
      canApply: false,
      errorCode: 'MISSING_SCHEDULE',
      reason: `${d0} 날짜에 ${applicant.name}님의 근무 데이터가 없습니다.`,
      subUser1: null,
      subUser2: null,
      affectedDates: [],
      summaryLines: [],
    };
  }

  if (leaveType === 'E') {
    if (applicantDay0.actual_shift !== 'E') {
      return {
        canApply: false,
        errorCode: 'WRONG_SHIFT',
        reason: `${d0}에 ${applicant.name}님은 E 근무가 아닙니다. (현재: ${applicantDay0.actual_shift})`,
        subUser1: null,
        subUser2: null,
        affectedDates: [d0],
        summaryLines: [],
      };
    }

    const { candidate: subE, blockedByRuleCount } = findAvailableSubByShift(
      day0List,
      profilesMap,
      unavailableSubs,
      d0,
      'Y2',
      new Set([applicantId])
    );

    if (!subE) {
      return {
        canApply: false,
        errorCode: 'NO_SUB_FOR_E',
        requiresManualOverride: true,
        reason:
          blockedByRuleCount > 0
            ? `${d0} E 대근 대상(Y2)이 대근 불가로 지정되어 대체자가 없습니다. 대근 불가 해제를 확인하거나 수동 대근자를 지정해 주세요.`
            : `${d0}에 E 대근을 맡을 수 있는 대체자(Y2)가 없습니다.`,
        subUser1: null,
        subUser2: null,
        affectedDates: [d0],
        summaryLines: [],
      };
    }

    return {
      canApply: true,
      subUser1: subE,
      subUser2: null,
      affectedDates: [d0],
      summaryLines: [
        `${d0}: ${applicant.name} 휴가(OFF)`,
        `${d0}: ${subE.name} E 대근 (원래 Y2)`,
      ],
    };
  }

  if (day1List.length === 0) {
    return {
      canApply: false,
      errorCode: 'MISSING_SCHEDULE',
      reason: `NW 휴가는 익일(${d1}) W 근무까지 포함되므로 ${d1} 근무표가 필요합니다.`,
      subUser1: null,
      subUser2: null,
      affectedDates: [d0, d1],
      summaryLines: [],
    };
  }

  const applicantDay1 = day1List.find((s) => s.user_id === applicantId);
  if (applicantDay0.actual_shift !== 'N' || applicantDay1?.actual_shift !== 'W') {
    return {
      canApply: false,
      errorCode: 'WRONG_SHIFT',
      reason: `NW 휴가는 ${d0} N 근무 및 ${d1} W 연속 근무자만 신청할 수 있습니다. (현재: ${d0} ${applicantDay0.actual_shift}, ${d1} ${applicantDay1?.actual_shift ?? '-'})`,
      subUser1: null,
      subUser2: null,
      affectedDates: [d0, d1],
      summaryLines: [],
    };
  }

  const { candidate: nwSub, blockedByRuleCount: blockedFirst } = findAvailableSubByShift(
    day0List,
    profilesMap,
    unavailableSubs,
    d0,
    'Y2',
    new Set([applicantId])
  );

  if (!nwSub) {
    return {
      canApply: false,
      errorCode: 'NO_SUB_FOR_NW_1ST',
      requiresManualOverride: true,
      reason:
        blockedFirst > 0
          ? `${d0} NW(N·W) 1차 대근 대상(Y2)이 대근 불가로 지정되어 휴가 대체자가 없습니다.`
          : `${d0} NW(N·W) 연속 근무를 대신할 1차 대근자(Y2)가 없습니다.`,
      subUser1: null,
      subUser2: null,
      affectedDates: [d0, d1],
      summaryLines: [],
    };
  }

  const { candidate: chainESub, blockedByRuleCount: blockedSecond } = findAvailableSubByShift(
    day1List,
    profilesMap,
    unavailableSubs,
    d1,
    'Y2',
    new Set([applicantId, nwSub.id])
  );

  if (!chainESub) {
    return {
      canApply: false,
      errorCode: 'NO_SUB_FOR_NW_2ND_CHAIN',
      requiresManualOverride: true,
      reason:
        blockedSecond > 0
          ? `${d1} 연쇄 E 대근 대상(Y2)이 대근 불가로 지정되어 휴가 대체자가 없습니다. (${nwSub.name}의 1차 NW 대근으로 ${d1} E가 비는 상황)`
          : `${d1} 연쇄 E 근무를 대신할 대근자(Y2)가 없습니다.`,
      subUser1: nwSub,
      subUser2: null,
      affectedDates: [d0, d1],
      summaryLines: [],
    };
  }

  return {
    canApply: true,
    subUser1: nwSub,
    subUser2: chainESub,
    affectedDates: [d0, d1],
    summaryLines: [
      `${d0}: ${applicant.name} N 휴가(OFF) / ${nwSub.name} N 대근 (원래 Y2)`,
      `${d1}: ${applicant.name} W 휴가(OFF) / ${nwSub.name} W 대근 (원래 E)`,
      `${d1}: ${chainESub.name} E 연쇄 대근 (원래 Y2)`,
    ],
  };
}

export function applyLeaveToSchedules(
  schedules: ScheduleRow[],
  applicantId: string,
  startDateStr: string,
  leaveType: LeaveType,
  subUser1Id: string,
  subUser2Id: string | null
): ScheduleRow[] {
  const d0 = startDateStr;
  const d1 = format(addDays(parseISO(startDateStr), 1), 'yyyy-MM-dd');

  return schedules.map((row) => {
    if (leaveType === 'E') {
      if (row.work_date === d0 && row.user_id === applicantId) {
        return { ...row, actual_shift: 'OFF', is_sub: false };
      }
      if (row.work_date === d0 && row.user_id === subUser1Id) {
        return { ...row, actual_shift: 'E', is_sub: true };
      }
      return row;
    }

    if (row.work_date === d0 && row.user_id === applicantId) {
      return { ...row, actual_shift: 'OFF', is_sub: false };
    }
    if (row.work_date === d1 && row.user_id === applicantId) {
      return { ...row, actual_shift: 'OFF', is_sub: false };
    }
    if (row.work_date === d0 && row.user_id === subUser1Id) {
      return { ...row, actual_shift: 'N', is_sub: true };
    }
    if (row.work_date === d1 && row.user_id === subUser1Id) {
      return { ...row, actual_shift: 'W', is_sub: true };
    }
    if (subUser2Id && row.work_date === d1 && row.user_id === subUser2Id) {
      return { ...row, actual_shift: 'E', is_sub: true };
    }

    return row;
  });
}

export function revertLeaveFromSchedules(
  schedules: ScheduleRow[],
  leaveRequest: LeaveRequestRow
): ScheduleRow[] {
  const d0 = leaveRequest.start_date;
  const d1 = format(addDays(parseISO(leaveRequest.start_date), 1), 'yyyy-MM-dd');

  const targetUserIds = new Set<string>([leaveRequest.user_id]);
  if (leaveRequest.sub_user_1) targetUserIds.add(leaveRequest.sub_user_1);
  if (leaveRequest.sub_user_2) targetUserIds.add(leaveRequest.sub_user_2);

  const targetDates = new Set<string>(
    leaveRequest.leave_type === 'NW' ? [d0, d1] : [d0]
  );

  return schedules.map((row) => {
    if (targetDates.has(row.work_date) && targetUserIds.has(row.user_id)) {
      return {
        ...row,
        actual_shift: row.original_shift,
        is_sub: false,
      };
    }
    return row;
  });
}