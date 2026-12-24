import React, { useEffect, useMemo, useState } from 'react';
import { addDays, format, parseISO } from 'date-fns';
import {
  AlertTriangle,
  Ban,
  Calendar,
  CheckCircle2,
  ClipboardList,
  Download,
  LogOut,
  PlusCircle,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { supabase } from './lib/supabase';
import {
  applyLeaveToSchedules,
  calculateLeaveAndSubs,
  generateSixMonthSchedules,
  revertLeaveFromSchedules,
  type BlockedOffShift,
  type LeaveRequestRow,
  type LeaveType,
  type Profile,
  type ScheduleRow,
  type UnavailableSubRow,
} from './utils/shiftEngine';

type TabKey = 'schedule' | 'leave' | 'admin';
type SubOverrideMode = 'auto' | 'y1_y2_user' | 'y1_as_e' | 'temp_t' | 'admin_force';
type ExportPeriodMode = 'month' | 'quarter';
type DayWorkSelectionValue =
  | LeaveType
  | 'Y1'
  | 'Y2'
  | 'LEAVE_OFF'
  | 'FORCE_E'
  | 'FORCE_NW';

const SHIFT_BADGE: Record<string, string> = {
  E: 'bg-sky-100 text-sky-800 border-sky-200',
  N: 'bg-sky-100 text-sky-800 border-sky-200',
  W: 'bg-sky-100 text-sky-800 border-sky-200',
  Y1: 'bg-emerald-100 text-emerald-800 border-emerald-200',
  Y2: 'bg-teal-100 text-teal-800 border-teal-200',
  T: 'bg-orange-100 text-orange-800 border-orange-200',
  휴: 'bg-rose-100 text-rose-800 border-rose-200',
  OFF: 'bg-rose-100 text-rose-800 border-rose-200',
};

function getShiftTextSizeClass(code: string, defaultClass = 'text-[11px]'): string {
  return code === 'E' ? 'text-[13.2px] leading-none' : defaultClass;
}

// 화면 표출 전용 순서 (교대근무 cycle_order 계산과는 분리)
const DISPLAY_NAME_ORDER = ['김선국', '하도경', '한승열', '지영석', '민동철'];

function getDisplayOrderRank(name?: string | null): number {
  if (!name) return 999;
  const idx = DISPLAY_NAME_ORDER.indexOf(name.trim());
  return idx === -1 ? 999 : idx;
}

const CYCLE_ORDER_SHIFT_MAP: Record<number, string> = {
  1: 'E',
  2: 'N',
  3: 'W',
  4: 'Y1',
  5: 'Y2',
};

function getCycleShiftLabel(cycleOrder?: number | null): string {
  if (!cycleOrder) return '미지정';
  const shift = CYCLE_ORDER_SHIFT_MAP[cycleOrder];
  return shift ? `${cycleOrder}(${shift})` : `${cycleOrder}`;
}

// 휴가 쉬는 날('OFF')은 '휴'로 표기
function formatShiftCode(code?: string | null): string {
  if (!code) return '-';
  if (code === 'OFF') return '휴';
  return code;
}

// 해당일 근무 상태 표기
function formatDayWorkStatusLabel(
  code?: string | null,
  blockedShifts: BlockedOffShift[] = []
): string {
  const formatted = formatShiftCode(code);
  if (formatted === '휴') return '휴가';
  if (blockedShifts.includes('Y1')) return 'Y1 대근불가';
  if (blockedShifts.includes('Y2')) return 'Y2 대근불가';
  if (formatted === 'Y1') return 'Y1';
  if (formatted === 'Y2') return 'Y2';
  return formatted;
}

// 화면용 대근 불가(Y1, Y2) 원형 배지
function UnavailableCircleBadge({ shift }: { shift: BlockedOffShift }) {
  const styleClass =
    shift === 'Y1'
      ? 'border-rose-500 bg-rose-50 text-rose-700'
      : 'border-amber-600 bg-amber-50 text-amber-800';

  return (
    <span
      title={`${shift} 대근불가`}
      className={`inline-flex items-center justify-center min-w-[22px] h-[22px] px-1 rounded-full border-2 text-[9px] font-extrabold leading-none shrink-0 ${styleClass}`}
    >
      {shift}
    </span>
  );
}

function buildMonthDays(year: number, month: number): {
  dateStr: string;
  dayNum: number;
  weekday: string;
  isWeekend: boolean;
}[] {
  if (!year || !month) return [];
  const lastDay = new Date(year, month, 0).getDate();
  const weekNames = ['일', '월', '화', '수', '목', '금', '토'];
  const list: { dateStr: string; dayNum: number; weekday: string; isWeekend: boolean }[] = [];

  for (let d = 1; d <= lastDay; d++) {
    const mm = String(month).padStart(2, '0');
    const dd = String(d).padStart(2, '0');
    const dateStr = `${year}-${mm}-${dd}`;
    const dow = new Date(year, month - 1, d).getDay();
    list.push({
      dateStr,
      dayNum: d,
      weekday: weekNames[dow],
      isWeekend: dow === 0 || dow === 6,
    });
  }
  return list;
}

function getQuarterMonths(yearMonth: string): { year: number; month: number; title: string }[] {
  const [yStr, mStr] = yearMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  if (!year || !month) return [];

  const qIndex = Math.floor((month - 1) / 3);
  const startMonth = qIndex * 3 + 1;
  return [0, 1, 2].map((offset) => {
    const m = startMonth + offset;
    return {
      year,
      month: m,
      title: `${year}년 ${m}월`,
    };
  });
}

export default function App() {
  const todayStr = format(new Date(), 'yyyy-MM-dd');

  const [sessionEmail, setSessionEmail] = useState<string | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [activeTab, setActiveTab] = useState<TabKey>('schedule');
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [leaveRequests, setLeaveRequests] = useState<LeaveRequestRow[]>([]);
  const [unavailableSubs, setUnavailableSubs] = useState<UnavailableSubRow[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [statusBanner, setStatusBanner] = useState<{ type: 'ok' | 'err'; msg: string } | null>(null);

  // 근무표 뷰 상태 (1일 / 1달)
  const [selectedDate, setSelectedDate] = useState<string>(todayStr);
  const [onlyMyShift, setOnlyMyShift] = useState(false);
  const [viewMode, setViewMode] = useState<'day' | 'month'>('day');
  const [selectedMonth, setSelectedMonth] = useState<string>(() => todayStr.slice(0, 7));

  // 엑셀 내보내기 기간 모드 (한달 / 분기별)
  const [exportMode, setExportMode] = useState<ExportPeriodMode>('month');

  // 로그인 개인용 휴가 신청 상태 + 예외처리 상태
  const [leaveDate, setLeaveDate] = useState<string>(todayStr);
  const [leaveSelection, setLeaveSelection] = useState<DayWorkSelectionValue>('E');
  const [subOverrideMode, setSubOverrideMode] = useState<SubOverrideMode>('auto');
  const [myOverrideUserId, setMyOverrideUserId] = useState<string>('');
  const [myY1AsEUserId, setMyY1AsEUserId] = useState<string>('');
  const [submittingLeave, setSubmittingLeave] = useState(false);

  // 로그인 개인용 대근 불가(Y1, Y2) 지정 상태
  const [blockDate, setBlockDate] = useState<string>(todayStr);
  const [blockDayShiftValue, setBlockDayShiftValue] = useState<string>('Y2');
  const [blockReason, setBlockReason] = useState('');
  const [blockErrorMsg, setBlockErrorMsg] = useState<string | null>(null);

  // 6개월 생성 상태
  const [genStartDate, setGenStartDate] = useState<string>(todayStr);
  const [generating, setGenerating] = useState(false);

  // 관리자용 통합 휴가·대근·근무 강제 지정 입력 상태 (전체 APC 근무자 대상)
  const [manualLeaveUserId, setManualLeaveUserId] = useState<string>('');
  const [manualLeaveDate, setManualLeaveDate] = useState<string>('2026-12-16');
  const [manualSelection, setManualSelection] = useState<DayWorkSelectionValue>('E');
  const [manualOverrideMode, setManualOverrideMode] = useState<SubOverrideMode>('auto');
  const [manualForceSub1Id, setManualForceSub1Id] = useState<string>('');
  const [manualForceSub2Id, setManualForceSub2Id] = useState<string>('');
  const [manualBlockShift, setManualBlockShift] = useState<BlockedOffShift>('Y2');
  const [manualBlockReason, setManualBlockReason] = useState('');
  const [manualBlockErrorMsg, setManualBlockErrorMsg] = useState<string | null>(null);
  const [manualForceBlockConfirmed, setManualForceBlockConfirmed] = useState(false);
  const [submittingManualLeave, setSubmittingManualLeave] = useState(false);

  const profileMap = useMemo(() => new Map(profiles.map((p) => [p.id, p])), [profiles]);
  const me = currentUserId ? profileMap.get(currentUserId) ?? null : null;

  // 권한 및 대상자 구분
  const isAdmin = me?.role === 'admin';
  const isApcWorker = me?.work_area === 'APC' && me?.cycle_order != null;
  const isViewer = me?.role === 'member' && !isApcWorker;

  // APC 실제 근무자 5명만 필터링 (work_area === 'APC' && cycle_order 1~5)
  const displayOrderedProfiles = useMemo(() => {
    return profiles
      .filter(
        (p) =>
          p.work_area === 'APC' &&
          p.cycle_order != null &&
          p.cycle_order >= 1 &&
          p.cycle_order <= 5
      )
      .sort((a, b) => {
        const ra = getDisplayOrderRank(a.name);
        const rb = getDisplayOrderRank(b.name);
        if (ra !== rb) return ra - rb;
        return (a.cycle_order ?? 99) - (b.cycle_order ?? 99);
      });
  }, [profiles]);

  useEffect(() => {
    if (isViewer && activeTab !== 'schedule') {
      setActiveTab('schedule');
    }
    if (!isAdmin && activeTab === 'admin') {
      setActiveTab('schedule');
    }
    if (!isApcWorker && onlyMyShift) {
      setOnlyMyShift(false);
    }
  }, [isViewer, isAdmin, isApcWorker, activeTab, onlyMyShift]);

  const visibleProfiles = useMemo(() => {
    if (onlyMyShift && isApcWorker && currentUserId) {
      const mine = profileMap.get(currentUserId);
      return mine ? [mine] : [];
    }
    return displayOrderedProfiles;
  }, [displayOrderedProfiles, onlyMyShift, isApcWorker, currentUserId, profileMap]);

  useEffect(() => {
    if (selectedDate && selectedDate.length >= 7) {
      setSelectedMonth(selectedDate.slice(0, 7));
    }
  }, [selectedDate]);

  const monthDays = useMemo(() => {
    const [yStr, mStr] = selectedMonth.split('-');
    return buildMonthDays(Number(yStr), Number(mStr));
  }, [selectedMonth]);

  const shiftMonth = (delta: number) => {
    const [yStr, mStr] = selectedMonth.split('-');
    const dt = new Date(Number(yStr), Number(mStr) - 1 + delta, 1);
    const nextMonth = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
    setSelectedMonth(nextMonth);
    setSelectedDate(`${nextMonth}-01`);
  };

  const scheduleMap = useMemo(() => {
    const map = new Map<string, ScheduleRow>();
    for (const s of schedules) {
      map.set(`${s.work_date}__${s.user_id}`, s);
    }
    return map;
  }, [schedules]);

  const unavailableMap = useMemo(() => {
    const map = new Map<string, BlockedOffShift[]>();
    for (const u of unavailableSubs) {
      const key = `${u.work_date}__${u.user_id}`;
      const list = map.get(key) ?? [];
      if (!list.includes(u.blocked_shift)) {
        list.push(u.blocked_shift);
      }
      map.set(key, list);
    }
    return map;
  }, [unavailableSubs]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      const user = data.session?.user ?? null;
      setCurrentUserId(user?.id ?? null);
      setSessionEmail(user?.email ?? null);
    });

    const { data: listener } = supabase.auth.onAuthStateChange((_event, session) => {
      const user = session?.user ?? null;
      setCurrentUserId(user?.id ?? null);
      setSessionEmail(user?.email ?? null);
    });

    return () => listener.subscription.unsubscribe();
  }, []);

  function getUserShiftOnDate(userId: string, dateStr: string): string | null {
    if (!userId || !dateStr) return null;
    const row = scheduleMap.get(`${dateStr}__${userId}`);
    return row?.actual_shift || row?.original_shift || null;
  }

  function getBlockedShiftsOnDate(userId: string, dateStr: string): BlockedOffShift[] {
    if (!userId || !dateStr) return [];
    return unavailableMap.get(`${dateStr}__${userId}`) ?? [];
  }

  function resolveDayWorkSelection(userId: string, dateStr: string): DayWorkSelectionValue | null {
    if (!userId || !dateStr) return null;
    const blocked = getBlockedShiftsOnDate(userId, dateStr);
    if (blocked.includes('Y1')) return 'Y1';
    if (blocked.includes('Y2')) return 'Y2';

    const todayShift = getUserShiftOnDate(userId, dateStr);
    const formattedToday = formatShiftCode(todayShift);

    if (formattedToday === '휴') {
      return 'LEAVE_OFF';
    }
    if (formattedToday === 'Y1' || formattedToday === 'Y2') {
      return formattedToday;
    }
    if (formattedToday === 'E') {
      return 'E';
    }

    const nextDateStr = format(addDays(parseISO(dateStr), 1), 'yyyy-MM-dd');
    const nextShift = formatShiftCode(getUserShiftOnDate(userId, nextDateStr));

    if (formattedToday === 'N' && nextShift === 'W') {
      return 'NW';
    }

    return null;
  }

  function syncLeaveSelectionWithDate(nextDate: string, userId = currentUserId) {
    if (!userId || !nextDate) return;
    const resolved = resolveDayWorkSelection(userId, nextDate);
    if (resolved) {
      setLeaveSelection(resolved);
      return;
    }

    const rawShift = formatShiftCode(getUserShiftOnDate(userId, nextDate));
    if (rawShift === 'N' || rawShift === 'W') {
      setLeaveSelection('LEAVE_OFF');
    } else {
      setLeaveSelection('E');
    }
  }

  function syncBlockDayShiftWithUserDate(nextUserId: string, nextDate: string) {
    if (!nextUserId || !nextDate) return;
    const blocked = getBlockedShiftsOnDate(nextUserId, nextDate);
    if (blocked.includes('Y2')) {
      setBlockDayShiftValue('Y2');
      return;
    }
    if (blocked.includes('Y1')) {
      setBlockDayShiftValue('Y1');
      return;
    }
    const rawShift = getUserShiftOnDate(nextUserId, nextDate);
    const formatted = formatShiftCode(rawShift);
    if (formatted && formatted !== '-') {
      setBlockDayShiftValue(formatted);
    }
  }

  function syncManualSelectionWithUserDate(nextUserId: string, nextDate: string) {
    if (!nextUserId || !nextDate) return;
    const resolved = resolveDayWorkSelection(nextUserId, nextDate);
    if (resolved) {
      setManualSelection(resolved);
      if (resolved === 'Y1' || resolved === 'Y2') {
        setManualBlockShift(resolved);
      }
      return;
    }

    const rawShift = formatShiftCode(getUserShiftOnDate(nextUserId, nextDate));
    if (rawShift === 'N' || rawShift === 'W') {
      setManualSelection('LEAVE_OFF');
    } else {
      setManualSelection('E');
    }
  }

  async function loadAllData() {
    setLoadingData(true);
    setStatusBanner(null);
    try {
      const [profRes, schedRes, leaveRes, unavailRes] = await Promise.all([
        supabase.from('profiles').select('*').order('cycle_order', { ascending: true }),
        supabase.from('schedules').select('*').order('work_date', { ascending: true }),
        supabase.from('leave_requests').select('*').order('created_at', { ascending: false }),
        supabase.from('unavailable_subs').select('*').order('work_date', { ascending: true }),
      ]);

      if (profRes.error) throw profRes.error;
      if (schedRes.error) throw schedRes.error;
      if (leaveRes.error) throw leaveRes.error;
      if (unavailRes.error) throw unavailRes.error;

      const loadedProfiles = (profRes.data ?? []) as Profile[];
      setProfiles(loadedProfiles);
      setSchedules((schedRes.data ?? []) as ScheduleRow[]);
      setLeaveRequests((leaveRes.data ?? []) as LeaveRequestRow[]);
      setUnavailableSubs((unavailRes.data ?? []) as UnavailableSubRow[]);

      const apcList = loadedProfiles.filter(
        (p) => p.work_area === 'APC' && p.cycle_order != null
      );
      if (!manualLeaveUserId && apcList[0]?.id) {
        setManualLeaveUserId(apcList[0].id);
      }
      if (!manualForceSub1Id && apcList[0]?.id) {
        setManualForceSub1Id(apcList[0].id);
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '데이터 로드 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    } finally {
      setLoadingData(false);
    }
  }

  useEffect(() => {
    if (currentUserId) {
      loadAllData();
    }
  }, [currentUserId]);

  useEffect(() => {
    if (schedules.length === 0) return;
    if (currentUserId && leaveDate) {
      syncLeaveSelectionWithDate(leaveDate, currentUserId);
    }
  }, [schedules, unavailableSubs, currentUserId, leaveDate]);

  useEffect(() => {
    if (schedules.length === 0) return;
    if (currentUserId && blockDate) {
      syncBlockDayShiftWithUserDate(currentUserId, blockDate);
    }
  }, [schedules, unavailableSubs, currentUserId, blockDate]);

  useEffect(() => {
    if (schedules.length === 0) return;
    if (manualLeaveUserId && manualLeaveDate) {
      syncManualSelectionWithUserDate(manualLeaveUserId, manualLeaveDate);
    }
  }, [schedules, unavailableSubs, manualLeaveUserId, manualLeaveDate]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    const { error } = await supabase.auth.signInWithPassword({
      email: loginEmail.trim(),
      password: loginPassword,
    });
    setAuthLoading(false);
    if (error) {
      setAuthError(error.message);
    }
  }

  async function handleLogout() {
    await supabase.auth.signOut();
    setSchedules([]);
    setLeaveRequests([]);
    setUnavailableSubs([]);
  }

  function handleLeaveDateChange(nextDate: string) {
    setLeaveDate(nextDate);
    if (currentUserId && nextDate) {
      syncLeaveSelectionWithDate(nextDate, currentUserId);
    }
  }

  function handleBlockDateChange(nextDate: string) {
    setBlockDate(nextDate);
    setBlockErrorMsg(null);
    if (currentUserId) {
      syncBlockDayShiftWithUserDate(currentUserId, nextDate);
    }
  }

  function handleManualLeaveChange(nextUserId: string, nextDate: string) {
    setManualLeaveUserId(nextUserId);
    setManualLeaveDate(nextDate);
    setManualBlockErrorMsg(null);
    setManualForceBlockConfirmed(false);
    syncManualSelectionWithUserDate(nextUserId, nextDate);
  }

  const leaveCurrentDayShift = useMemo(() => {
    if (!currentUserId || !leaveDate) return null;
    return getUserShiftOnDate(currentUserId, leaveDate);
  }, [currentUserId, leaveDate, scheduleMap]);

  const leaveCurrentBlockedShifts = useMemo(() => {
    if (!currentUserId || !leaveDate) return [];
    return getBlockedShiftsOnDate(currentUserId, leaveDate);
  }, [currentUserId, leaveDate, unavailableMap]);

  const blockCurrentDayShift = useMemo(() => {
    if (!currentUserId || !blockDate) return null;
    return getUserShiftOnDate(currentUserId, blockDate);
  }, [currentUserId, blockDate, scheduleMap]);

  const blockCurrentBlockedShifts = useMemo(() => {
    if (!currentUserId || !blockDate) return [];
    return getBlockedShiftsOnDate(currentUserId, blockDate);
  }, [currentUserId, blockDate, unavailableMap]);

  const blockShiftOptions = useMemo(() => {
    const base: string[] = ['Y1', 'Y2'];
    const currentFormatted = formatShiftCode(blockCurrentDayShift);
    if (currentFormatted && currentFormatted !== '-' && !base.includes(currentFormatted)) {
      base.unshift(currentFormatted);
    }
    if (blockDayShiftValue && !base.includes(blockDayShiftValue)) {
      base.unshift(blockDayShiftValue);
    }
    return base;
  }, [blockCurrentDayShift, blockDayShiftValue]);

  const effectiveBlockShiftToSave: BlockedOffShift =
    blockDayShiftValue === 'Y1' ? 'Y1' : 'Y2';

  const manualCurrentDayShift = useMemo(() => {
    return getUserShiftOnDate(manualLeaveUserId, manualLeaveDate);
  }, [manualLeaveUserId, manualLeaveDate, scheduleMap]);

  const manualCurrentBlockedShifts = useMemo(() => {
    return getBlockedShiftsOnDate(manualLeaveUserId, manualLeaveDate);
  }, [manualLeaveUserId, manualLeaveDate, unavailableMap]);

  const isLeaveNonApplicable =
    leaveSelection === 'Y1' || leaveSelection === 'Y2' || leaveSelection === 'LEAVE_OFF';
  const effectiveLeaveType: LeaveType = leaveSelection === 'NW' ? 'NW' : 'E';

  const isManualForceShift =
    manualSelection === 'FORCE_E' || manualSelection === 'FORCE_NW';

  const isManualNonApplicable =
    manualSelection === 'Y1' ||
    manualSelection === 'Y2' ||
    manualSelection === 'LEAVE_OFF';
  const effectiveManualLeaveType: LeaveType = manualSelection === 'NW' ? 'NW' : 'E';

  function findY1Y2CandidatesForLeave(
    targetUserId: string,
    targetDate: string,
    targetType: LeaveType
  ): Profile[] {
    if (!targetDate) return [];
    const d0 = targetDate;
    const d1 = format(addDays(parseISO(targetDate), 1), 'yyyy-MM-dd');
    const targetDates = targetType === 'NW' ? [d0, d1] : [d0];

    const allowedShifts: BlockedOffShift[] = ['Y1', 'Y2'];
    const consecutiveIds = new Set<string>();
    const consecutiveList: Profile[] = [];

    if (targetType === 'NW') {
      for (const shiftCode of allowedShifts) {
        for (const p of displayOrderedProfiles) {
          if (p.id === targetUserId || consecutiveIds.has(p.id)) continue;

          const s0 = getUserShiftOnDate(p.id, d0);
          const s1 = getUserShiftOnDate(p.id, d1);
          const b0 = getBlockedShiftsOnDate(p.id, d0);
          const b1 = getBlockedShiftsOnDate(p.id, d1);

          const isContinuousShift = s0 === shiftCode && s1 === shiftCode;
          const isNotBlocked = !b0.includes(shiftCode) && !b1.includes(shiftCode);

          if (isContinuousShift && isNotBlocked) {
            consecutiveIds.add(p.id);
            consecutiveList.push(p);
          }
        }
      }

      if (consecutiveList.length > 0) {
        return consecutiveList;
      }
    }

    const fallbackIds = new Set<string>();
    const fallbackList: Profile[] = [];

    for (const shiftCode of allowedShifts) {
      for (const dateStr of targetDates) {
        for (const p of displayOrderedProfiles) {
          if (p.id === targetUserId || fallbackIds.has(p.id)) continue;
          const s = getUserShiftOnDate(p.id, dateStr);
          const b = getBlockedShiftsOnDate(p.id, dateStr);
          if (s === shiftCode && !b.includes(shiftCode)) {
            fallbackIds.add(p.id);
            fallbackList.push(p);
          }
        }
      }
    }

    return fallbackList;
  }

  // Y2 부재 시 Y1 근무자를 'E' 대근으로 지정하기 위한 Y1 근무자 후보 탐색
  function findY1CandidatesForEDuty(
    targetUserId: string,
    targetDate: string,
    targetType: LeaveType
  ): Profile[] {
    if (!targetDate) return [];
    const d0 = targetDate;
    const d1 = format(addDays(parseISO(targetDate), 1), 'yyyy-MM-dd');
    const targetDates = targetType === 'NW' ? [d0, d1] : [d0];

    const consecutiveIds = new Set<string>();
    const consecutiveList: Profile[] = [];

    if (targetType === 'NW') {
      for (const p of displayOrderedProfiles) {
        if (p.id === targetUserId || consecutiveIds.has(p.id)) continue;
        const s0 = getUserShiftOnDate(p.id, d0);
        const s1 = getUserShiftOnDate(p.id, d1);
        const b0 = getBlockedShiftsOnDate(p.id, d0);
        const b1 = getBlockedShiftsOnDate(p.id, d1);
        if (s0 === 'Y1' && s1 === 'Y1' && !b0.includes('Y1') && !b1.includes('Y1')) {
          consecutiveIds.add(p.id);
          consecutiveList.push(p);
        }
      }
      if (consecutiveList.length > 0) {
        return consecutiveList;
      }
    }

    const list: Profile[] = [];
    const seen = new Set<string>();
    for (const dateStr of targetDates) {
      for (const p of displayOrderedProfiles) {
        if (p.id === targetUserId || seen.has(p.id)) continue;
        const s = getUserShiftOnDate(p.id, dateStr);
        const b = getBlockedShiftsOnDate(p.id, dateStr);
        if (s === 'Y1' && !b.includes('Y1')) {
          seen.add(p.id);
          list.push(p);
        }
      }
    }
    return list;
  }

  const dayRows = useMemo(() => {
    const apcIdSet = new Set(displayOrderedProfiles.map((p) => p.id));
    const rows = schedules.filter((s) => s.work_date === selectedDate && apcIdSet.has(s.user_id));
    const filtered =
      onlyMyShift && isApcWorker && currentUserId
        ? rows.filter((r) => r.user_id === currentUserId)
        : rows;
    return filtered.sort((a, b) => {
      const pa = profileMap.get(a.user_id);
      const pb = profileMap.get(b.user_id);
      const ra = getDisplayOrderRank(pa?.name);
      const rb = getDisplayOrderRank(pb?.name);
      if (ra !== rb) return ra - rb;
      return (pa?.cycle_order ?? 99) - (pb?.cycle_order ?? 99);
    });
  }, [schedules, selectedDate, onlyMyShift, isApcWorker, currentUserId, profileMap, displayOrderedProfiles]);

  const leavePreview = useMemo(() => {
    if (!currentUserId || !isApcWorker || isLeaveNonApplicable) return null;
    return calculateLeaveAndSubs(
      schedules,
      displayOrderedProfiles,
      currentUserId,
      leaveDate,
      effectiveLeaveType,
      unavailableSubs
    );
  }, [
    schedules,
    displayOrderedProfiles,
    currentUserId,
    isApcWorker,
    leaveDate,
    isLeaveNonApplicable,
    effectiveLeaveType,
    unavailableSubs,
  ]);

  const leaveY1Y2Candidates = useMemo(() => {
    if (!currentUserId || !isApcWorker || isLeaveNonApplicable) return [];
    return findY1Y2CandidatesForLeave(currentUserId, leaveDate, effectiveLeaveType);
  }, [
    currentUserId,
    isApcWorker,
    leaveDate,
    isLeaveNonApplicable,
    effectiveLeaveType,
    displayOrderedProfiles,
    scheduleMap,
    unavailableMap,
  ]);

  const leaveY1AsECandidates = useMemo(() => {
    if (!currentUserId || !isApcWorker || isLeaveNonApplicable) return [];
    return findY1CandidatesForEDuty(currentUserId, leaveDate, effectiveLeaveType);
  }, [
    currentUserId,
    isApcWorker,
    leaveDate,
    isLeaveNonApplicable,
    effectiveLeaveType,
    displayOrderedProfiles,
    scheduleMap,
    unavailableMap,
  ]);

  useEffect(() => {
    if (leaveY1Y2Candidates.length > 0) {
      if (!myOverrideUserId || !leaveY1Y2Candidates.some((c) => c.id === myOverrideUserId)) {
        setMyOverrideUserId(leaveY1Y2Candidates[0].id);
      }
    } else {
      setMyOverrideUserId('');
    }
  }, [leaveY1Y2Candidates, myOverrideUserId]);

  useEffect(() => {
    if (leaveY1AsECandidates.length > 0) {
      if (!myY1AsEUserId || !leaveY1AsECandidates.some((c) => c.id === myY1AsEUserId)) {
        setMyY1AsEUserId(leaveY1AsECandidates[0].id);
      }
    } else {
      setMyY1AsEUserId('');
    }
  }, [leaveY1AsECandidates, myY1AsEUserId]);

  const manualLeavePreview = useMemo(() => {
    if (!manualLeaveUserId || !manualLeaveDate || isManualForceShift || isManualNonApplicable) {
      return null;
    }
    return calculateLeaveAndSubs(
      schedules,
      displayOrderedProfiles,
      manualLeaveUserId,
      manualLeaveDate,
      effectiveManualLeaveType,
      unavailableSubs
    );
  }, [
    schedules,
    displayOrderedProfiles,
    manualLeaveUserId,
    manualLeaveDate,
    isManualForceShift,
    isManualNonApplicable,
    effectiveManualLeaveType,
    unavailableSubs,
  ]);

  const manualY1Y2Candidates = useMemo(() => {
    if (!manualLeaveUserId || !manualLeaveDate || isManualForceShift || isManualNonApplicable) {
      return [];
    }
    return findY1Y2CandidatesForLeave(manualLeaveUserId, manualLeaveDate, effectiveManualLeaveType);
  }, [
    manualLeaveUserId,
    manualLeaveDate,
    isManualForceShift,
    isManualNonApplicable,
    effectiveManualLeaveType,
    displayOrderedProfiles,
    scheduleMap,
    unavailableMap,
  ]);

  useEffect(() => {
    if (manualY1Y2Candidates.length > 0) {
      if (!manualForceSub1Id || !manualY1Y2Candidates.some((c) => c.id === manualForceSub1Id)) {
        setManualForceSub1Id(manualY1Y2Candidates[0].id);
      }
    }
  }, [manualY1Y2Candidates, manualForceSub1Id]);

  function getCoveredShiftCodeForDate(
    startDateStr: string,
    dateStr: string,
    targetType: LeaveType
  ): string {
    if (targetType === 'E') {
      return 'E';
    }
    if (targetType === 'NW') {
      return dateStr === startDateStr ? 'N' : 'W';
    }
    return 'E';
  }

  async function persistLeaveWithException(params: {
    targetUserId: string;
    targetDate: string;
    targetType: LeaveType;
    overrideMode: SubOverrideMode;
    selectedY1Y2UserId: string;
    selectedY1AsEUserId?: string;
    forceSub1Id: string;
    forceSub2Id: string;
    autoResult: ReturnType<typeof calculateLeaveAndSubs> | null;
  }) {
    const {
      targetUserId,
      targetDate,
      targetType,
      overrideMode,
      selectedY1Y2UserId,
      selectedY1AsEUserId = '',
      forceSub1Id,
      forceSub2Id,
      autoResult,
    } = params;

    const d0 = targetDate;
    const d1 = format(addDays(parseISO(targetDate), 1), 'yyyy-MM-dd');
    const targetDates = new Set(targetType === 'NW' ? [d0, d1] : [d0]);

    let finalSub1Id: string | null = null;
    let finalSub2Id: string | null = autoResult?.subUser2 ? autoResult.subUser2.id : null;
    let isTempT = false;

    if (overrideMode === 'auto') {
      if (!autoResult || !autoResult.canApply || !autoResult.subUser1) {
        throw new Error(autoResult?.reason || '자동 대근 배정 조건을 충족하지 못했습니다.');
      }
      finalSub1Id = autoResult.subUser1.id;
    } else if (overrideMode === 'y1_y2_user') {
      if (!selectedY1Y2UserId || selectedY1Y2UserId === targetUserId) {
        throw new Error('해당 휴가일에 대근으로 배정할 Y1/Y2 근무자를 선택해 주세요.');
      }
      finalSub1Id = selectedY1Y2UserId;
      if (targetType === 'NW') {
        finalSub2Id = selectedY1Y2UserId;
      }
    } else if (overrideMode === 'y1_as_e') {
      if (!selectedY1AsEUserId || selectedY1AsEUserId === targetUserId) {
        throw new Error('E 근무자로 대근 지정할 Y1 근무자를 선택해 주세요.');
      }
      finalSub1Id = selectedY1AsEUserId;
      if (targetType === 'NW') {
        finalSub2Id = selectedY1AsEUserId;
      }
    } else if (overrideMode === 'admin_force') {
      if (!forceSub1Id || forceSub1Id === targetUserId) {
        throw new Error('강제 지정할 대근자를 선택해 주세요.');
      }
      finalSub1Id = forceSub1Id;
      finalSub2Id = targetType === 'NW' ? forceSub2Id || forceSub1Id : null;
    } else if (overrideMode === 'temp_t') {
      isTempT = true;
      finalSub1Id = null;
      finalSub2Id = null;
    }

    const baseApplied = applyLeaveToSchedules(
      schedules,
      targetUserId,
      targetDate,
      targetType,
      finalSub1Id ?? targetUserId,
      finalSub2Id
    );

    const affectedRows = baseApplied
      .filter((r) => targetDates.has(r.work_date))
      .map((r) => {
        if (overrideMode === 'y1_y2_user' && finalSub1Id) {
          if (r.user_id === finalSub1Id) {
            return {
              ...r,
              actual_shift: getCoveredShiftCodeForDate(targetDate, r.work_date, targetType),
              is_sub: true,
            };
          }
          if (targetType === 'NW' && r.user_id !== targetUserId && r.actual_shift === 'OFF') {
            return {
              ...r,
              actual_shift: r.original_shift,
              is_sub: false,
            };
          }
        }

        if (overrideMode === 'y1_as_e' && finalSub1Id) {
          if (r.user_id === finalSub1Id) {
            return {
              ...r,
              actual_shift: 'E',
              is_sub: true,
            };
          }
          if (targetType === 'NW' && r.user_id !== targetUserId && r.actual_shift === 'OFF') {
            return {
              ...r,
              actual_shift: r.original_shift,
              is_sub: false,
            };
          }
        }

        if (overrideMode === 'admin_force') {
          const daySubId = r.work_date === d0 ? finalSub1Id : finalSub2Id || finalSub1Id;
          if (daySubId && r.user_id === daySubId) {
            return {
              ...r,
              actual_shift: getCoveredShiftCodeForDate(targetDate, r.work_date, targetType),
              is_sub: true,
            };
          }
          if (r.user_id !== targetUserId && r.user_id !== daySubId && r.actual_shift === 'OFF') {
            return {
              ...r,
              actual_shift: r.original_shift,
              is_sub: false,
            };
          }
        }

        if (isTempT && r.user_id === targetUserId) {
          return {
            ...r,
            actual_shift: 'T',
            is_sub: true,
          };
        }

        return r;
      });

    const { error: upsertErr } = await supabase
      .from('schedules')
      .upsert(affectedRows, { onConflict: 'work_date,user_id' });
    if (upsertErr) throw upsertErr;

    const { error: leaveErr } = await supabase.from('leave_requests').insert({
      user_id: targetUserId,
      start_date: targetDate,
      leave_type: targetType,
      sub_user_1: isTempT ? null : finalSub1Id,
      sub_user_2: isTempT ? null : finalSub2Id,
      status: 'approved',
    });
    if (leaveErr) throw leaveErr;

    const targetName = profileMap.get(targetUserId)?.name ?? '근무자';
    const coveredLabel = targetType === 'NW' ? 'NW(N/W)' : 'E';
    if (isTempT) {
      return `${targetName}님 ${targetDate} (${targetType}) 휴가 및 외부 임시('T') 대근이 반영되었습니다.`;
    }
    if (overrideMode === 'y1_as_e' && finalSub1Id) {
      const subName = profileMap.get(finalSub1Id)?.name ?? '근무자';
      return `${targetName}님 ${targetDate} (${targetType}) 휴가에 Y1 ${subName}님 E 대근이 반영되었습니다.`;
    }
    if (overrideMode === 'y1_y2_user' && finalSub1Id) {
      const subName = profileMap.get(finalSub1Id)?.name ?? '근무자';
      return `${targetName}님 ${targetDate} (${targetType}) 휴가에 ${subName}님 ${coveredLabel} 대근이 반영되었습니다.`;
    }
    if (overrideMode === 'admin_force' && finalSub1Id) {
      const sub1Name = profileMap.get(finalSub1Id)?.name ?? '근무자';
      const sub2Name = finalSub2Id ? profileMap.get(finalSub2Id)?.name : null;
      return `${targetName}님 ${targetDate} (${targetType}) 휴가에 관리자 지정 대근(${sub1Name}${
        sub2Name && sub2Name !== sub1Name ? ` / ${sub2Name}` : ''
      })이 반영되었습니다.`;
    }
    return `${targetName}님 ${targetDate} (${targetType}) 휴가 및 자동 대근 배정이 반영되었습니다.`;
  }

  async function handleSubmitLeave() {
    if (!currentUserId || !isApcWorker || isLeaveNonApplicable) return;
    setSubmittingLeave(true);
    setStatusBanner(null);

    try {
      const msg = await persistLeaveWithException({
        targetUserId: currentUserId,
        targetDate: leaveDate,
        targetType: effectiveLeaveType,
        overrideMode: subOverrideMode,
        selectedY1Y2UserId: myOverrideUserId,
        selectedY1AsEUserId: myY1AsEUserId,
        forceSub1Id: myOverrideUserId,
        forceSub2Id: myOverrideUserId,
        autoResult: leavePreview,
      });
      setStatusBanner({ type: 'ok', msg });
      await loadAllData();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '휴가 저장 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    } finally {
      setSubmittingLeave(false);
    }
  }

  async function handleSubmitManualLeave() {
    if (!isAdmin || !manualLeaveUserId || isManualForceShift || isManualNonApplicable) return;
    setSubmittingManualLeave(true);
    setStatusBanner(null);

    try {
      const msg = await persistLeaveWithException({
        targetUserId: manualLeaveUserId,
        targetDate: manualLeaveDate,
        targetType: effectiveManualLeaveType,
        overrideMode: manualOverrideMode,
        selectedY1Y2UserId: manualForceSub1Id,
        forceSub1Id: manualForceSub1Id,
        forceSub2Id: manualForceSub2Id,
        autoResult: manualLeavePreview,
      });
      setStatusBanner({ type: 'ok', msg });
      await loadAllData();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '수동 휴가 저장 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    } finally {
      setSubmittingManualLeave(false);
    }
  }

  async function handleAdminForceAssignShift() {
    if (!isAdmin || !manualLeaveUserId || !manualLeaveDate || !isManualForceShift) return;
    setSubmittingManualLeave(true);
    setStatusBanner(null);

    try {
      const d0 = manualLeaveDate;
      const d1 = format(addDays(parseISO(manualLeaveDate), 1), 'yyyy-MM-dd');
      const personName = profileMap.get(manualLeaveUserId)?.name ?? '근무자';
      const updates: ScheduleRow[] = [];

      if (manualSelection === 'FORCE_E') {
        const existing = scheduleMap.get(`${d0}__${manualLeaveUserId}`);
        updates.push({
          ...(existing ?? {
            work_date: d0,
            user_id: manualLeaveUserId,
            original_shift: 'E',
          }),
          work_date: d0,
          user_id: manualLeaveUserId,
          actual_shift: 'E',
          is_sub: true,
        } as ScheduleRow);
      } else if (manualSelection === 'FORCE_NW') {
        const existingD0 = scheduleMap.get(`${d0}__${manualLeaveUserId}`);
        const existingD1 = scheduleMap.get(`${d1}__${manualLeaveUserId}`);

        updates.push(
          {
            ...(existingD0 ?? {
              work_date: d0,
              user_id: manualLeaveUserId,
              original_shift: 'N',
            }),
            work_date: d0,
            user_id: manualLeaveUserId,
            actual_shift: 'N',
            is_sub: true,
          } as ScheduleRow,
          {
            ...(existingD1 ?? {
              work_date: d1,
              user_id: manualLeaveUserId,
              original_shift: 'W',
            }),
            work_date: d1,
            user_id: manualLeaveUserId,
            actual_shift: 'W',
            is_sub: true,
          } as ScheduleRow
        );
      }

      const { error } = await supabase
        .from('schedules')
        .upsert(updates, { onConflict: 'work_date,user_id' });
      if (error) throw error;

      setStatusBanner({
        type: 'ok',
        msg:
          manualSelection === 'FORCE_E'
            ? `${personName}님 ${d0} 근무가 'E 대근'으로 지정되었습니다.`
            : `${personName}님 ${d0}(N 대) ~ ${d1}(W 대) 근무가 'NW 대근'으로 지정되었습니다.`,
      });
      await loadAllData();
    } catch (err: unknown) {
      const message =
        err instanceof Error ? err.message : '근무 강제 지정 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    } finally {
      setSubmittingManualLeave(false);
    }
  }

  async function handleCancelLeave(req: LeaveRequestRow) {
    if (!req.id) return;
    setStatusBanner(null);
    try {
      const reverted = revertLeaveFromSchedules(schedules, req);
      const d0 = req.start_date;
      const d1 = format(addDays(parseISO(req.start_date), 1), 'yyyy-MM-dd');
      const targetDates = new Set(req.leave_type === 'NW' ? [d0, d1] : [d0]);
      const affectedRows = reverted.filter((r) => targetDates.has(r.work_date));

      const { error: upErr } = await supabase
        .from('schedules')
        .upsert(affectedRows, { onConflict: 'work_date,user_id' });
      if (upErr) throw upErr;

      const { error: reqErr } = await supabase
        .from('leave_requests')
        .update({ status: 'cancelled' })
        .eq('id', req.id);
      if (reqErr) throw reqErr;

      setStatusBanner({ type: 'ok', msg: '휴가가 취소되고 원래 근무로 복구되었습니다.' });
      await loadAllData();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '휴가 취소 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    }
  }

  function findAssignedLeaveForSub(
    targetDate: string,
    targetUserId: string,
    targetBlockedShift: BlockedOffShift
  ): { requesterName: string; leaveDate: string; leaveType: LeaveType } | null {
    for (const req of leaveRequests) {
      if (req.status !== 'approved') continue;

      const d0 = req.start_date;
      const d1 = format(addDays(parseISO(req.start_date), 1), 'yyyy-MM-dd');
      const appliesOnTargetDate =
        req.leave_type === 'NW' ? targetDate === d0 || targetDate === d1 : targetDate === d0;

      if (!appliesOnTargetDate) continue;

      const isSub1 = req.sub_user_1 === targetUserId;
      const isSub2 = req.sub_user_2 === targetUserId;
      if (!isSub1 && !isSub2) continue;

      const schedRow = scheduleMap.get(`${targetDate}__${targetUserId}`);
      const assignedShift = schedRow?.actual_shift;

      const matchesShift =
        targetBlockedShift === 'Y1'
          ? assignedShift === 'Y1' || isSub1
          : assignedShift === 'Y2' || isSub1;

      if (matchesShift) {
        const requesterName = profileMap.get(req.user_id)?.name ?? '근무자';
        return {
          requesterName,
          leaveDate: req.start_date,
          leaveType: req.leave_type,
        };
      }
    }
    return null;
  }

  async function saveUnavailableSubRecord(params: {
    targetDate: string;
    targetUserId: string;
    targetBlockedShift: BlockedOffShift;
    reasonText: string;
    allowAdminForce?: boolean;
    isForceConfirmed?: boolean;
    onRequireForceConfirm?: () => void;
    onError: (msg: string) => void;
    onClearError: () => void;
  }) {
    const {
      targetDate,
      targetUserId,
      targetBlockedShift,
      reasonText,
      allowAdminForce = false,
      isForceConfirmed = false,
      onRequireForceConfirm,
      onError,
      onClearError,
    } = params;
    if (!targetUserId) return;
    setStatusBanner(null);
    onClearError();

    const assignedConflict = findAssignedLeaveForSub(targetDate, targetUserId, targetBlockedShift);
    if (assignedConflict) {
      const targetPersonName = profileMap.get(targetUserId)?.name ?? '해당 근무자';
      if (allowAdminForce && !isForceConfirmed) {
        onRequireForceConfirm?.();
        onError(
          `[경고] ${targetDate} ${targetBlockedShift}는 현재 ${assignedConflict.requesterName}님의 ${assignedConflict.leaveDate}(${assignedConflict.leaveType}) 휴가로 ${targetPersonName}님이 ${targetBlockedShift} 대근 배정된 상태입니다. 그래도 지정하려면 아래 '경고 확인 · 강제 대근불가 저장' 버튼을 다시 눌러주세요.`
        );
        return;
      }

      if (!allowAdminForce) {
        onError(
          `${targetDate} ${targetBlockedShift} 대근불가 신청이 제한되었습니다. 현재 ${assignedConflict.requesterName}님의 ${assignedConflict.leaveDate}(${assignedConflict.leaveType}) 휴가로 ${targetPersonName}님이 ${targetBlockedShift} 대근을 해야 합니다. 그래도 대근불가하다면 관리자에게 문의해 주세요.`
        );
        return;
      }
    }

    try {
      const { error } = await supabase.from('unavailable_subs').insert({
        work_date: targetDate,
        user_id: targetUserId,
        blocked_shift: targetBlockedShift,
        reason: reasonText.trim() || null,
      });
      if (error) throw error;
      onClearError();
      setStatusBanner({
        type: 'ok',
        msg: `${targetDate} (${targetBlockedShift} 대근불가)${
          assignedConflict && allowAdminForce ? ' 강제 지정' : ''
        }이 저장되었습니다.`,
      });
      await loadAllData();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '대근불가 저장 실패';
      onError(message);
    }
  }

  async function handleAddMyUnavailableSub(e: React.FormEvent) {
    e.preventDefault();
    if (!currentUserId || !isApcWorker) return;
    await saveUnavailableSubRecord({
      targetDate: blockDate,
      targetUserId: currentUserId,
      targetBlockedShift: effectiveBlockShiftToSave,
      reasonText: blockReason,
      onError: setBlockErrorMsg,
      onClearError: () => {
        setBlockErrorMsg(null);
        setBlockReason('');
      },
    });
  }

  async function handleAddManualUnavailableSub() {
    if (!isAdmin) return;
    await saveUnavailableSubRecord({
      targetDate: manualLeaveDate,
      targetUserId: manualLeaveUserId,
      targetBlockedShift: manualBlockShift,
      reasonText: manualBlockReason,
      allowAdminForce: true,
      isForceConfirmed: manualForceBlockConfirmed,
      onRequireForceConfirm: () => setManualForceBlockConfirmed(true),
      onError: setManualBlockErrorMsg,
      onClearError: () => {
        setManualBlockErrorMsg(null);
        setManualBlockReason('');
        setManualForceBlockConfirmed(false);
      },
    });
  }

  async function handleRemoveUnavailableSub(id?: number) {
    if (!id) return;
    const { error } = await supabase.from('unavailable_subs').delete().eq('id', id);
    if (!error) {
      setStatusBanner({ type: 'ok', msg: '대근불가 지정이 해제되었습니다.' });
      await loadAllData();
    }
  }

  async function handleGenerateSixMonths() {
    if (!isAdmin) return;
    setGenerating(true);
    setStatusBanner(null);
    try {
      const generated = generateSixMonthSchedules(displayOrderedProfiles, genStartDate, 6, 7);
      const chunkSize = 500;
      for (let i = 0; i < generated.length; i += chunkSize) {
        const chunk = generated.slice(i, i + chunkSize);
        const { error } = await supabase
          .from('schedules')
          .upsert(chunk, { onConflict: 'work_date,user_id' });
        if (error) throw error;
      }
      setStatusBanner({
        type: 'ok',
        msg: `${genStartDate} 기준 6개월(+여유 7일) 근무표(${generated.length}건) 생성 완료!`,
      });
      setSelectedDate(genStartDate);
      await loadAllData();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : '근무표 생성 중 오류가 발생했습니다.';
      setStatusBanner({ type: 'err', msg: message });
    } finally {
      setGenerating(false);
    }
  }

  function renderSingleMonthExcelTable(year: number, month: number, titleText: string) {
    const days = buildMonthDays(year, month);
    if (days.length === 0) return '';

    const dayHeaderCells = days
      .map(
        (d) =>
          `<th style="border:1px solid #94a3b8;background:#1e293b;color:#ffffff;padding:5px 7px;white-space:nowrap;font-size:10pt;">${d.dayNum}일</th>`
      )
      .join('');

    const weekdayHeaderCells = days
      .map(
        (d) =>
          `<th style="border:1px solid #94a3b8;background:#334155;color:#f8fafc;padding:4px 7px;white-space:nowrap;font-size:10pt;">${d.weekday}</th>`
      )
      .join('');

    const bodyRows = displayOrderedProfiles
      .map((p) => {
        const dayCells = days
          .map((d) => {
            const item = scheduleMap.get(`${d.dateStr}__${p.id}`);
            const rawCode = item?.actual_shift || item?.original_shift || '-';
            const code = formatShiftCode(rawCode);
            const blockedList = unavailableMap.get(`${d.dateStr}__${p.id}`) ?? [];
            const hasBlocked = blockedList.length > 0;

            if (hasBlocked) {
              const blockedBadgesHtml = blockedList
                .map(
                  (b) =>
                    `<span style="display:inline-block;border:2px solid #dc2626;color:#b91c1c;background:#fef2f2;border-radius:9999px;padding:1px 5px;font-size:10pt;font-weight:900;line-height:1.25;">${b}</span>`
                )
                .join('');
              return `<td style="border:1px solid #cbd5e1;background:#fffbeb;padding:5px 7px;text-align:center;white-space:nowrap;font-size:10pt;">${blockedBadgesHtml}</td>`;
            }

            const subSuffixHtml = item?.is_sub ? ' 대' : '';
            let bg = d.isWeekend ? '#fffbeb' : '#ffffff';
            if (code === '휴') {
              bg = '#ffedd5';
            } else if (item?.is_sub) {
              bg = '#fef08a';
            }

            return `<td style="border:1px solid #cbd5e1;background:${bg};padding:5px 7px;text-align:center;white-space:nowrap;font-size:10pt;">${code}${subSuffixHtml}</td>`;
          })
          .join('');

        return `<tr>
          <td style="border:1px solid #94a3b8;background:#f1f5f9;font-weight:bold;padding:5px 9px;white-space:nowrap;font-size:10pt;">${p.name}</td>
          ${dayCells}
        </tr>`;
      })
      .join('');

    return `
      <h4 style="font-family:Malgun Gothic,sans-serif;font-size:10pt;margin:8px 0 6px 0;">${titleText}</h4>
      <table style="border-collapse:collapse;font-family:Malgun Gothic,sans-serif;font-size:10pt;">
        <thead>
          <tr>
            <th rowspan="2" style="border:1px solid #94a3b8;background:#0f172a;color:#ffffff;padding:5px 9px;white-space:nowrap;font-size:10pt;vertical-align:middle;">이름</th>
            ${dayHeaderCells}
          </tr>
          <tr>
            ${weekdayHeaderCells}
          </tr>
        </thead>
        <tbody>
          ${bodyRows}
        </tbody>
      </table>
    `;
  }

  function handleExportHorizontalExcel() {
    const [yStr, mStr] = selectedMonth.split('-');
    const year = Number(yStr);
    const month = Number(mStr);
    if (!year || !month) {
      setStatusBanner({ type: 'err', msg: '출력할 월 정보를 확인할 수 없습니다.' });
      return;
    }

    const spacerRows = `<br/><br/>`;

    let tablesHtml = '';
    let docTitle = '';
    let fileBaseName = '';

    if (exportMode === 'quarter') {
      const qMonths = getQuarterMonths(selectedMonth);
      const qIndex = Math.floor((month - 1) / 3) + 1;
      docTitle = `${year}년 ${qIndex}분기 APC 근무표 (월별 세로 구분)`;
      fileBaseName = `${year}년_${qIndex}분기_APC근무표_가로형`;
      tablesHtml = qMonths
        .map((qm) => renderSingleMonthExcelTable(qm.year, qm.month, qm.title))
        .filter(Boolean)
        .join(spacerRows);
    } else {
      docTitle = `${year}년 ${month}월 APC 근무표`;
      fileBaseName = `${year}년_${month}월_APC근무표_가로형`;
      tablesHtml = renderSingleMonthExcelTable(year, month, docTitle);
    }

    if (!tablesHtml) {
      setStatusBanner({ type: 'err', msg: '출력할 근무표 데이터가 없습니다.' });
      return;
    }

    const html = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${docTitle}</title>
</head>
<body style="font-size:10pt;">
  <h3 style="font-family:Malgun Gothic,sans-serif;font-size:10pt;">${docTitle}</h3>
  ${tablesHtml}
</body>
</html>`;

    const blob = new Blob(['\ufeff', html], { type: 'application/vnd.ms-excel;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${fileBaseName}.xls`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    setStatusBanner({
      type: 'ok',
      msg: `${fileBaseName}.xls 파일을 다운로드했습니다.`,
    });
  }

  if (!currentUserId) {
    return (
      <div className="min-h-screen bg-slate-100 flex items-center justify-center p-4">
        <div className="w-full max-w-sm bg-white rounded-2xl shadow-md p-6 border border-slate-200">
          <div className="flex items-center gap-2 text-slate-900 font-bold text-lg mb-1">
            <ClipboardList className="w-5 h-5 text-indigo-600" />
            TVMCR Shift Management
          </div>
          <p className="text-xs text-slate-500 mb-5">APC 5인 3교대 근무표 조회 및 휴가·대근 관리</p>

          <form onSubmit={handleLogin} className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">이메일</label>
              <input
                type="email"
                required
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">비밀번호</label>
              <input
                type="password"
                required
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {authError && (
              <div className="rounded-xl bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-700">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading}
              className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-sm transition disabled:opacity-50"
            >
              {authLoading ? '로그인 중...' : '로그인'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 flex justify-center">
      <div className="w-full max-w-md bg-white min-h-screen flex flex-col shadow-lg">
        {/* 상단 헤더 */}
        <header className="sticky top-0 z-30 h-[56px] bg-slate-900 text-white px-4 py-2.5 flex items-center justify-between">
          <div>
            <div className="text-sm font-bold flex items-center gap-1.5 leading-tight">
              <span>TVMCR Shift Management</span>
              {isAdmin && (
                <span className="text-[10px] bg-amber-400 text-slate-950 px-1.5 py-0.5 rounded font-bold">
                  ADMIN
                </span>
              )}
              {isViewer && (
                <span className="text-[10px] bg-slate-600 text-white px-1.5 py-0.5 rounded font-bold">
                  조회전용
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-300 leading-tight">
              {me?.name ?? sessionEmail}
              {me?.work_area ? ` [${me.work_area}]` : ''} · APC 5인 3교대 (E·N·W·Y1·Y2)
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              onClick={loadAllData}
              title="새로고침"
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              <RefreshCw className={`w-4 h-4 ${loadingData ? 'animate-spin' : ''}`} />
            </button>
            <button
              onClick={handleLogout}
              title="로그아웃"
              className="p-2 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* 알림 배너 */}
        {statusBanner && (
          <div
            className={`mx-3 mt-3 rounded-xl px-3 py-2.5 text-xs font-medium flex items-center gap-2 border ${
              statusBanner.type === 'ok'
                ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                : 'bg-rose-50 text-rose-800 border-rose-200'
            }`}
          >
            {statusBanner.type === 'ok' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{statusBanner.msg}</span>
          </div>
        )}

        {/* 본문 */}
        <main className="flex-1 p-3.5 pb-24 space-y-4">
          {activeTab === 'schedule' && (
            <section className="space-y-3">
              <div className="bg-slate-50 border border-slate-200 rounded-2xl p-3 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="inline-flex rounded-xl border border-slate-300 bg-white p-0.5">
                    <button
                      type="button"
                      onClick={() => setViewMode('day')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                        viewMode === 'day' ? 'bg-indigo-600 text-white' : 'text-slate-600'
                      }`}
                    >
                      1일 단위
                    </button>
                    <button
                      type="button"
                      onClick={() => setViewMode('month')}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition ${
                        viewMode === 'month' ? 'bg-indigo-600 text-white' : 'text-slate-600'
                      }`}
                    >
                      1달 단위
                    </button>
                  </div>

                  {isApcWorker && (
                    <button
                      type="button"
                      onClick={() => setOnlyMyShift((v) => !v)}
                      className={`text-xs px-2.5 py-1 rounded-full font-medium border transition ${
                        onlyMyShift
                          ? 'bg-indigo-600 text-white border-indigo-600'
                          : 'bg-white text-slate-600 border-slate-300'
                      }`}
                    >
                      {onlyMyShift ? '내 근무만' : '전체 5명'}
                    </button>
                  )}
                </div>

                {viewMode === 'day' ? (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedDate(format(addDays(parseISO(selectedDate), -1), 'yyyy-MM-dd'))
                      }
                      className="px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs font-semibold"
                    >
                      이전일
                    </button>
                    <input
                      type="date"
                      value={selectedDate}
                      onChange={(e) => setSelectedDate(e.target.value)}
                      className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm font-medium bg-white"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setSelectedDate(format(addDays(parseISO(selectedDate), 1), 'yyyy-MM-dd'))
                      }
                      className="px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs font-semibold"
                    >
                      다음일
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => shiftMonth(-1)}
                        className="px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs font-semibold"
                      >
                        이전달
                      </button>
                      <input
                        type="month"
                        value={selectedMonth}
                        onChange={(e) => {
                          if (!e.target.value) return;
                          setSelectedMonth(e.target.value);
                          setSelectedDate(`${e.target.value}-01`);
                        }}
                        className="flex-1 rounded-xl border border-slate-300 px-3 py-2 text-sm font-medium bg-white"
                      />
                      <button
                        type="button"
                        onClick={() => shiftMonth(1)}
                        className="px-3 py-2 rounded-xl bg-white border border-slate-300 text-xs font-semibold"
                      >
                        다음달
                      </button>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200">
                      <div className="inline-flex rounded-xl border border-slate-300 bg-white p-0.5">
                        <button
                          type="button"
                          onClick={() => setExportMode('month')}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${
                            exportMode === 'month' ? 'bg-slate-800 text-white' : 'text-slate-600'
                          }`}
                        >
                          한달 엑셀
                        </button>
                        <button
                          type="button"
                          onClick={() => setExportMode('quarter')}
                          className={`px-2 py-1 rounded-lg text-[11px] font-semibold ${
                            exportMode === 'quarter' ? 'bg-slate-800 text-white' : 'text-slate-600'
                          }`}
                        >
                          분기 엑셀
                        </button>
                      </div>

                      <button
                        type="button"
                        onClick={handleExportHorizontalExcel}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        엑셀 다운로드
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {viewMode === 'day' ? (
                dayRows.length === 0 ? (
                  <div className="text-center py-10 bg-slate-50 rounded-2xl border border-dashed border-slate-300 text-xs text-slate-500">
                    선택한 날짜({selectedDate})의 근무표가 없습니다.
                    <br />
                    관리자 탭에서 6개월 근무표를 먼저 생성해 주세요.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {dayRows.map((row) => {
                      const person = profileMap.get(row.user_id);
                      const isMe = row.user_id === currentUserId;
                      const displayCode = formatShiftCode(row.actual_shift);
                      const origCode = formatShiftCode(row.original_shift);
                      const blockedList = unavailableMap.get(`${row.work_date}__${row.user_id}`) ?? [];
                      const hasBlocked = blockedList.length > 0;

                      return (
                        <div
                          key={`${row.work_date}-${row.user_id}`}
                          className={`rounded-2xl border p-3.5 flex items-center justify-between ${
                            isMe ? 'bg-indigo-50/60 border-indigo-200' : 'bg-white border-slate-200'
                          }`}
                        >
                          <div>
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-sm">{person?.name ?? '근무자'}</span>
                              {isMe && (
                                <span className="text-[10px] bg-indigo-600 text-white px-1.5 py-0.5 rounded-full">
                                  나
                                </span>
                              )}
                              {!hasBlocked && row.is_sub && (
                                <span className="text-[10px] bg-amber-100 text-amber-800 border border-amber-200 px-1.5 py-0.5 rounded-full font-semibold">
                                  대근
                                </span>
                              )}
                              {blockedList.map((b) => (
                                <UnavailableCircleBadge key={b} shift={b} />
                              ))}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              기본 사이클: {origCode}
                              {!hasBlocked && displayCode !== origCode && ` → 변경: ${displayCode}`}
                            </div>
                          </div>

                          {!hasBlocked && (
                            <span
                              className={`px-3 py-1.5 rounded-xl font-bold border ${
                                getShiftTextSizeClass(displayCode, 'text-xs')
                              } ${SHIFT_BADGE[displayCode] ?? 'bg-slate-100 text-slate-700'}`}
                            >
                              {displayCode}
                            </span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )
              ) : (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-slate-600 px-1">
                    <span>오늘({todayStr.slice(5)}) 강조 표시</span>
                    <div className="flex items-center gap-1">
                      <UnavailableCircleBadge shift="Y1" />
                      <span>Y1불가 ·</span>
                      <UnavailableCircleBadge shift="Y2" />
                      <span>Y2불가</span>
                    </div>
                  </div>

                  <div className="rounded-2xl border border-slate-200 bg-white">
                    <div className="sticky top-[56px] z-20 flex bg-slate-800 text-white text-xs font-bold rounded-t-2xl overflow-x-auto border-b border-slate-700">
                      <div className="w-[92px] shrink-0 px-2 py-2.5 bg-slate-900 border-r border-slate-700">
                        날짜
                      </div>
                      {visibleProfiles.map((p) => (
                        <div
                          key={p.id}
                          className="flex-1 min-w-[54px] px-1.5 py-2.5 text-center whitespace-nowrap"
                        >
                          {p.name}
                        </div>
                      ))}
                    </div>

                    <div className="divide-y divide-slate-200">
                      {monthDays.map((d) => {
                        const isToday = d.dateStr === todayStr;
                        const isSelected = d.dateStr === selectedDate;
                        return (
                          <div
                            key={d.dateStr}
                            className={`flex items-center text-xs ${
                              isToday
                                ? 'bg-sky-50/90 ring-1 ring-inset ring-sky-300'
                                : isSelected
                                ? 'bg-indigo-50/80'
                                : d.isWeekend
                                ? 'bg-amber-50/40'
                                : 'bg-white'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedDate(d.dateStr);
                                setViewMode('day');
                              }}
                              title="클릭하면 1일 상세 보기로 이동"
                              className={`w-[92px] shrink-0 px-2 py-2 text-left font-semibold whitespace-nowrap border-r border-slate-200 flex items-center gap-1 ${
                                isToday
                                  ? 'bg-sky-600 text-white'
                                  : isSelected
                                  ? 'bg-indigo-100 text-indigo-900'
                                  : d.isWeekend
                                  ? 'bg-amber-50 text-rose-600'
                                  : 'bg-slate-50/70 text-slate-800'
                              }`}
                            >
                              <span>
                                {d.dayNum}일 ({d.weekday})
                              </span>
                              {isToday && (
                                <span className="text-[9px] bg-white text-sky-700 px-1 py-0.2 rounded font-bold">
                                  오늘
                                </span>
                              )}
                            </button>

                            {visibleProfiles.map((p) => {
                              const item = scheduleMap.get(`${d.dateStr}__${p.id}`);
                              const rawCode = item?.actual_shift || item?.original_shift || '-';
                              const code = formatShiftCode(rawCode);
                              const badgeClass =
                                SHIFT_BADGE[code] ?? 'bg-slate-100 text-slate-500 border-slate-200';
                              const blockedList = unavailableMap.get(`${d.dateStr}__${p.id}`) ?? [];
                              const hasBlocked = blockedList.length > 0;

                              return (
                                <div
                                  key={p.id}
                                  className="flex-1 min-w-[54px] px-1 py-1.5 flex flex-col items-center justify-center gap-1"
                                >
                                  {hasBlocked ? (
                                    <div className="flex items-center justify-center gap-1">
                                      {blockedList.map((b) => (
                                        <UnavailableCircleBadge key={b} shift={b} />
                                      ))}
                                    </div>
                                  ) : (
                                    <span
                                      className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-md border font-bold ${
                                        getShiftTextSizeClass(code, 'text-[11px]')
                                      } ${badgeClass}`}
                                    >
                                      {code}
                                      {item?.is_sub && (
                                        <span className="text-[9px] text-amber-900 bg-amber-200/80 px-1 rounded">
                                          대
                                        </span>
                                      )}
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </section>
          )}

          {activeTab === 'leave' && !isViewer && (
            <section className="space-y-4">
              {isApcWorker && (
                <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-bold flex items-center gap-1.5">
                      <PlusCircle className="w-4 h-4 text-indigo-600" />
                      내 휴가 신청
                    </h2>
                    <span className="text-[11px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-full">
                      {me?.name ?? '본인'}
                    </span>
                  </div>

                  <div className="space-y-3">
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          시작일
                        </label>
                        <input
                          type="date"
                          value={leaveDate}
                          onChange={(e) => handleLeaveDateChange(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          해당일 근무
                        </label>
                        <select
                          value={leaveSelection}
                          onChange={(e) => setLeaveSelection(e.target.value as DayWorkSelectionValue)}
                          className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                        >
                          <option value="E">E를 휴가로</option>
                          <option value="NW">NW를 휴가로</option>
                          {leaveSelection === 'LEAVE_OFF' && (
                            <option value="LEAVE_OFF">
                              {formatDayWorkStatusLabel(leaveCurrentDayShift, leaveCurrentBlockedShifts)}{' '}
                              (신청 불가 - 조회용)
                            </option>
                          )}
                          {leaveSelection === 'Y1' && (
                            <option value="Y1">
                              {leaveCurrentBlockedShifts.includes('Y1') ? 'Y1 대근불가' : 'Y1'} (신청
                              불가 - 조회용)
                            </option>
                          )}
                          {leaveSelection === 'Y2' && (
                            <option value="Y2">
                              {leaveCurrentBlockedShifts.includes('Y2') ? 'Y2 대근불가' : 'Y2'} (신청
                              불가 - 조회용)
                            </option>
                          )}
                        </select>
                      </div>
                    </div>

                    {isLeaveNonApplicable ? (
                      <div className="rounded-xl p-3 text-xs border bg-slate-100 border-slate-200 text-slate-600 font-medium">
                        선택한 날짜({leaveDate})의 해당일 근무는{' '}
                        <span className="font-bold">
                          {formatDayWorkStatusLabel(leaveCurrentDayShift, leaveCurrentBlockedShifts)}
                        </span>
                        이므로 휴가 신청 대상이 아니며 조회 전용으로 표시됩니다.
                      </div>
                    ) : (
                      <>
                        <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2">
                          <label className="block text-[11px] font-semibold text-slate-700">
                            대근 예외처리 (Y2 부재 / NW 대근 등)
                          </label>
                          <select
                            value={subOverrideMode}
                            onChange={(e) => setSubOverrideMode(e.target.value as SubOverrideMode)}
                            className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                          >
                            <option value="auto">자동 대근 계산 사용</option>
                            <option value="y1_y2_user">
                              Y2 부재 -&gt; Y1·Y2 근무자 NW 대근으로 지정
                            </option>
                            <option value="y1_as_e">
                              Y2 부재 시 Y1을 E 근무자로 대근 지정
                            </option>
                            <option value="temp_t">외부 임시 인력 (&apos;T&apos;) 표시</option>
                          </select>

                          {subOverrideMode === 'y1_y2_user' && (
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-slate-600">
                                NW 대근할 Y1 / Y2 근무자 선택
                              </label>
                              <select
                                value={myOverrideUserId}
                                onChange={(e) => setMyOverrideUserId(e.target.value)}
                                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                              >
                                {leaveY1Y2Candidates.length === 0 ? (
                                  <option value="">선택 가능한 Y1/Y2 근무자 없음</option>
                                ) : (
                                  leaveY1Y2Candidates.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name} ({effectiveLeaveType === 'NW' ? 'NW 대근' : 'E 대근'})
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          )}

                          {subOverrideMode === 'y1_as_e' && (
                            <div className="space-y-1">
                              <label className="block text-[11px] font-semibold text-slate-600">
                                E 근무자로 대근 지정할 Y1 근무자 선택
                              </label>
                              <select
                                value={myY1AsEUserId}
                                onChange={(e) => setMyY1AsEUserId(e.target.value)}
                                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                              >
                                {leaveY1AsECandidates.length === 0 ? (
                                  <option value="">선택 가능한 Y1 근무자 없음</option>
                                ) : (
                                  leaveY1AsECandidates.map((c) => (
                                    <option key={c.id} value={c.id}>
                                      {c.name} (Y1 → E 대근)
                                    </option>
                                  ))
                                )}
                              </select>
                            </div>
                          )}
                        </div>

                        {leavePreview && (
                          <div
                            className={`rounded-xl p-3 text-xs border space-y-1.5 ${
                              subOverrideMode === 'y1_y2_user'
                                ? myOverrideUserId
                                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                                  : 'bg-rose-50 border-rose-200 text-rose-800'
                                : subOverrideMode === 'y1_as_e'
                                ? myY1AsEUserId
                                  ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                                  : 'bg-rose-50 border-rose-200 text-rose-800'
                                : subOverrideMode === 'temp_t' || leavePreview.canApply
                                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                                : 'bg-rose-50 border-rose-200 text-rose-800'
                            }`}
                          >
                            {subOverrideMode === 'temp_t' ? (
                              <div className="font-semibold">
                                외부 임시 대근(&apos;T&apos;)으로 표시하고 휴가일(&apos;휴가&apos;)을 반영합니다.
                              </div>
                            ) : subOverrideMode === 'y1_as_e' ? (
                              myY1AsEUserId ? (
                                <div className="font-semibold">
                                  Y1 근무자({profileMap.get(myY1AsEUserId)?.name})를 E 근무자 대근으로 지정합니다.
                                </div>
                              ) : (
                                <div className="font-semibold">선택 가능한 Y1 근무자가 없습니다.</div>
                              )
                            ) : subOverrideMode === 'y1_y2_user' ? (
                              myOverrideUserId ? (
                                <div className="font-semibold">
                                  선택한 Y1/Y2 근무자({profileMap.get(myOverrideUserId)?.name})를{' '}
                                  NW(N/W) 대근으로 지정합니다.
                                </div>
                              ) : (
                                <div className="font-semibold">
                                  선택 가능한 Y1/Y2 대근 근무자가 없습니다.
                                </div>
                              )
                            ) : leavePreview.canApply ? (
                              <>
                                <div className="font-bold flex items-center gap-1">
                                  <UserCheck className="w-3.5 h-3.5" />
                                  자동 대근 배정 미리보기
                                </div>
                                {leavePreview.summaryLines.map((line, idx) => (
                                  <div key={idx} className="text-[11px]">
                                    - {line}
                                  </div>
                                ))}
                              </>
                            ) : (
                              <div className="font-semibold flex items-start gap-1.5">
                                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                                <span>
                                  {leavePreview.reason} (위 예외처리에서 Y1·Y2 NW 대근, Y1의 E 대근
                                  지정 또는 &apos;T&apos;를 선택하거나 관리자에게 문의하세요.)
                                </span>
                              </div>
                            )}
                          </div>
                        )}

                        <button
                          type="button"
                          disabled={
                            submittingLeave ||
                            (subOverrideMode === 'auto' && !leavePreview?.canApply) ||
                            (subOverrideMode === 'y1_y2_user' && !myOverrideUserId) ||
                            (subOverrideMode === 'y1_as_e' && !myY1AsEUserId)
                          }
                          onClick={handleSubmitLeave}
                          className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-xs transition disabled:opacity-40"
                        >
                          {submittingLeave ? '반영 중...' : '휴가 및 대근 확정'}
                        </button>
                      </>
                    )}
                  </div>

                  {/* 대근 불가(Y1, Y2) 지정 영역 */}
                  <form
                    onSubmit={handleAddMyUnavailableSub}
                    className="pt-4 border-t border-slate-200 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold flex items-center gap-1.5">
                        <Ban className="w-4 h-4 text-rose-600" />
                        내 대근불가(Y1, Y2) 지정
                      </h3>
                      <div className="flex items-center gap-1 text-[11px] text-slate-600">
                        <UnavailableCircleBadge shift="Y1" />
                        <span>Y1 ·</span>
                        <UnavailableCircleBadge shift="Y2" />
                        <span>Y2</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          날짜
                        </label>
                        <input
                          type="date"
                          value={blockDate}
                          onChange={(e) => handleBlockDateChange(e.target.value)}
                          className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs"
                        />
                      </div>
                      <div>
                        <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                          해당일 근무
                        </label>
                        <select
                          value={blockDayShiftValue}
                          onChange={(e) => {
                            setBlockDayShiftValue(e.target.value);
                            setBlockErrorMsg(null);
                          }}
                          className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                        >
                          {blockShiftOptions.map((optCode) => (
                            <option key={optCode} value={optCode}>
                              {formatDayWorkStatusLabel(optCode, blockCurrentBlockedShifts)}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <input
                      type="text"
                      value={blockReason}
                      onChange={(e) => setBlockReason(e.target.value)}
                      placeholder="사유 (선택: 개인 일정, 교육 등)"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                    />

                    {blockErrorMsg && (
                      <div className="rounded-xl p-3 text-xs border bg-rose-50 border-rose-200 text-rose-800 font-semibold flex items-start gap-1.5">
                        <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                        <span>{blockErrorMsg}</span>
                      </div>
                    )}

                    <button
                      type="submit"
                      className="w-full rounded-xl bg-slate-800 hover:bg-slate-900 text-white font-semibold py-2 text-xs"
                    >
                      대근 불가 등록
                    </button>

                    {unavailableSubs.length > 0 && (
                      <div className="pt-2 border-t border-slate-100 space-y-1.5">
                        {unavailableSubs.map((u) => (
                          <div
                            key={u.id}
                            className="flex items-center justify-between text-xs bg-slate-50 px-3 py-2 rounded-xl"
                          >
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-semibold">{u.work_date}</span>
                              <span>·</span>
                              <span>{profileMap.get(u.user_id)?.name}</span>
                              <UnavailableCircleBadge shift={u.blocked_shift} />
                              <span className="text-rose-700 font-semibold">
                                {u.blocked_shift} 대근불가
                              </span>
                              {u.reason && <span className="text-slate-500">({u.reason})</span>}
                            </div>
                            {(u.user_id === currentUserId || isAdmin) && (
                              <button
                                type="button"
                                onClick={() => handleRemoveUnavailableSub(u.id)}
                                className="text-slate-400 hover:text-rose-600"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </form>
                </div>
              )}

              {/* 휴가 신청 이력 및 취소 */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5">
                <h2 className="text-sm font-bold">휴가 신청 내역</h2>
                {leaveRequests.length === 0 ? (
                  <p className="text-xs text-slate-400">등록된 휴가 내역이 없습니다.</p>
                ) : (
                  <div className="space-y-2">
                    {leaveRequests.map((req) => {
                      const applicant = profileMap.get(req.user_id);
                      const sub1 = req.sub_user_1 ? profileMap.get(req.sub_user_1) : null;
                      const sub2 = req.sub_user_2 ? profileMap.get(req.sub_user_2) : null;
                      return (
                        <div
                          key={req.id}
                          className="rounded-xl border border-slate-200 p-3 text-xs flex items-center justify-between gap-2"
                        >
                          <div>
                            <div className="font-bold">
                              {applicant?.name} · {req.start_date} ({req.leave_type} → 휴가)
                              {req.status === 'cancelled' && (
                                <span className="ml-1.5 text-[10px] bg-slate-200 text-slate-600 px-1.5 py-0.5 rounded">
                                  취소됨
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              대근1: {sub1?.name ?? 'T(임시)'}
                              {sub2 && sub2.id !== req.sub_user_1 ? ` / 대근2: ${sub2.name}` : ''}
                            </div>
                          </div>
                          {req.status === 'approved' &&
                            (req.user_id === currentUserId || isAdmin) && (
                              <button
                                type="button"
                                onClick={() => handleCancelLeave(req)}
                                className="px-2.5 py-1.5 rounded-lg bg-rose-50 text-rose-700 border border-rose-200 font-semibold shrink-0"
                              >
                                휴가 취소
                              </button>
                            )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          )}

          {activeTab === 'admin' && isAdmin && (
            <section className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-indigo-600" />
                  6개월 근무표 일괄 생성
                </h2>
                <p className="text-xs text-slate-500 leading-relaxed">
                  APC 5명의 <code className="bg-slate-100 px-1 rounded">cycle_order</code>(1~5)
                  설정을 기준으로 선택한 시작일부터 6개월(+여유 7일) 치 기본 근무표를 생성합니다.
                </p>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    근무표 시작일
                  </label>
                  <input
                    type="date"
                    value={genStartDate}
                    onChange={(e) => setGenStartDate(e.target.value)}
                    className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                  />
                </div>

                <div className="bg-slate-50 rounded-xl p-3 text-xs space-y-1">
                  <div className="font-semibold text-slate-700">등록된 APC 근무자(5명) 확인</div>
                  {displayOrderedProfiles.map((p) => (
                    <div key={p.id} className="flex justify-between text-[11px] text-slate-600">
                      <span>{p.name}</span>
                      <span>교대순서: {getCycleShiftLabel(p.cycle_order)}</span>
                    </div>
                  ))}
                </div>

                <button
                  type="button"
                  disabled={generating || !isAdmin}
                  onClick={handleGenerateSixMonths}
                  className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-xs transition disabled:opacity-40"
                >
                  {generating ? '6개월 근무표 생성 중...' : '6개월 근무표 생성 및 저장'}
                </button>
              </div>

              {/* 관리자용 통합 전체 개인별 휴가 수동 입력 + 대근 근무 지정 + 대근 강제 지정 + 대근 불가(Y1, Y2) 신청 */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3">
                <h2 className="text-sm font-bold flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-indigo-600" />
                  개인별 휴가 · 대근 강제 지정 · 대근불가 (Admin)
                </h2>
                <p className="text-[11px] text-slate-500 leading-relaxed">
                  APC 근무자 중 대상 인원과 날짜를 고른 뒤 E/NW 대근 근무 지정, 대근 직접 지정,
                  또는 Y1·Y2 대근불가를 등록할 수 있습니다.
                </p>

                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      근무자
                    </label>
                    <select
                      value={manualLeaveUserId}
                      onChange={(e) => handleManualLeaveChange(e.target.value, manualLeaveDate)}
                      disabled={!isAdmin}
                      className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs bg-white disabled:bg-slate-100"
                    >
                      {displayOrderedProfiles.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      날짜
                    </label>
                    <input
                      type="date"
                      value={manualLeaveDate}
                      onChange={(e) => handleManualLeaveChange(manualLeaveUserId, e.target.value)}
                      disabled={!isAdmin}
                      className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs disabled:bg-slate-100"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                      해당일 근무
                    </label>
                    <select
                      value={manualSelection}
                      onChange={(e) => {
                        const val = e.target.value as DayWorkSelectionValue;
                        setManualSelection(val);
                        setManualBlockErrorMsg(null);
                        setManualForceBlockConfirmed(false);
                        if (val === 'Y1' || val === 'Y2') {
                          setManualBlockShift(val);
                        }
                      }}
                      disabled={!isAdmin}
                      className="w-full rounded-xl border border-slate-300 px-2 py-2 text-xs bg-white disabled:bg-slate-100"
                    >
                      <option value="E">E를 휴가로</option>
                      <option value="NW">NW를 휴가로</option>
                      <option value="FORCE_E">E 대근 근무로 지정</option>
                      <option value="FORCE_NW">NW 대근 근무로 지정</option>
                      {manualSelection === 'LEAVE_OFF' && (
                        <option value="LEAVE_OFF">
                          {formatDayWorkStatusLabel(
                            manualCurrentDayShift,
                            manualCurrentBlockedShifts
                          )}{' '}
                          (조회용)
                        </option>
                      )}
                      {manualSelection === 'Y1' && (
                        <option value="Y1">
                          {manualCurrentBlockedShifts.includes('Y1') ? 'Y1 대근불가' : 'Y1'} (조회용)
                        </option>
                      )}
                      {manualSelection === 'Y2' && (
                        <option value="Y2">
                          {manualCurrentBlockedShifts.includes('Y2') ? 'Y2 대근불가' : 'Y2'} (조회용)
                        </option>
                      )}
                    </select>
                  </div>
                </div>

                {isManualForceShift ? (
                  <>
                    <div className="rounded-xl p-3 text-xs border bg-sky-50 border-sky-200 text-sky-900 font-medium">
                      {manualSelection === 'FORCE_E' ? (
                        <>
                          <span className="font-bold">
                            {profileMap.get(manualLeaveUserId)?.name ?? ''}
                          </span>
                          님의 <span className="font-bold">{manualLeaveDate}</span> 근무를{' '}
                          <span className="font-bold">E 대근 근무</span>로 지정합니다.
                        </>
                      ) : (
                        <>
                          <span className="font-bold">
                            {profileMap.get(manualLeaveUserId)?.name ?? ''}
                          </span>
                          님의 <span className="font-bold">{manualLeaveDate}</span>(N 대) ~{' '}
                          <span className="font-bold">
                            {format(addDays(parseISO(manualLeaveDate), 1), 'yyyy-MM-dd')}
                          </span>
                          (W 대) 근무를 <span className="font-bold">NW 대근 근무</span>로 지정합니다.
                        </>
                      )}
                    </div>

                    <button
                      type="button"
                      disabled={!isAdmin || submittingManualLeave}
                      onClick={handleAdminForceAssignShift}
                      className="w-full rounded-xl bg-sky-600 hover:bg-sky-700 text-white font-semibold py-2.5 text-xs transition disabled:opacity-40"
                    >
                      {submittingManualLeave
                        ? '반영 중...'
                        : manualSelection === 'FORCE_E'
                        ? 'E 대근 근무 지정 저장'
                        : 'NW 대근 근무 지정 저장'}
                    </button>
                  </>
                ) : !isManualNonApplicable ? (
                  <>
                    <div className="bg-slate-50 border border-slate-200 rounded-xl p-2.5 space-y-2.5">
                      <label className="block text-[11px] font-semibold text-slate-700">
                        대근 배정 방식 (Admin 강제 지정 / Y1·Y2 예외 / 임시 T)
                      </label>
                      <select
                        value={manualOverrideMode}
                        onChange={(e) => setManualOverrideMode(e.target.value as SubOverrideMode)}
                        disabled={!isAdmin}
                        className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white disabled:bg-slate-100"
                      >
                        <option value="auto">자동 대근 계산 사용</option>
                        <option value="admin_force">관리자 대근 강제 지정 (직접 선택)</option>
                        <option value="y1_y2_user">
                          Y2 부재 -&gt; Y1·Y2 근무자 NW 대근으로 지정
                        </option>
                        <option value="temp_t">외부 임시 인력 (&apos;T&apos;) 표시</option>
                      </select>

                      {manualOverrideMode === 'admin_force' && (
                        <div className="space-y-2 pt-1">
                          <div>
                            <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                              {effectiveManualLeaveType === 'NW'
                                ? '대근자 지정 (N일차 / 기본)'
                                : '대근자 지정 (E 대근)'}
                            </label>
                            <select
                              value={manualForceSub1Id}
                              onChange={(e) => setManualForceSub1Id(e.target.value)}
                              className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                            >
                              {displayOrderedProfiles
                                .filter((p) => p.id !== manualLeaveUserId)
                                .map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.name} ({getCycleShiftLabel(p.cycle_order)})
                                  </option>
                                ))}
                            </select>
                          </div>

                          {effectiveManualLeaveType === 'NW' && (
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                                W일차 대근자 (선택 · 미선택 시 위 대근자와 동일)
                              </label>
                              <select
                                value={manualForceSub2Id}
                                onChange={(e) => setManualForceSub2Id(e.target.value)}
                                className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                              >
                                <option value="">위 대근자와 동일하게 NW 대근</option>
                                {displayOrderedProfiles
                                  .filter((p) => p.id !== manualLeaveUserId)
                                  .map((p) => (
                                    <option key={p.id} value={p.id}>
                                      {p.name} ({getCycleShiftLabel(p.cycle_order)})
                                    </option>
                                  ))}
                              </select>
                            </div>
                          )}
                        </div>
                      )}

                      {manualOverrideMode === 'y1_y2_user' && (
                        <div className="space-y-1">
                          <label className="block text-[11px] font-semibold text-slate-600">
                            대근할 Y1 / Y2 근무자 선택
                          </label>
                          <select
                            value={manualForceSub1Id}
                            onChange={(e) => setManualForceSub1Id(e.target.value)}
                            className="w-full rounded-xl border border-slate-300 px-2.5 py-2 text-xs bg-white"
                          >
                            {manualY1Y2Candidates.length === 0 ? (
                              <option value="">선택 가능한 Y1/Y2 근무자 없음</option>
                            ) : (
                              manualY1Y2Candidates.map((c) => (
                                <option key={c.id} value={c.id}>
                                  {c.name} ({effectiveManualLeaveType === 'NW' ? 'NW 대근' : 'E 대근'})
                                </option>
                              ))
                            )}
                          </select>
                        </div>
                      )}
                    </div>

                    {manualLeavePreview && (
                      <div
                        className={`rounded-xl p-3 text-xs border space-y-1 ${
                          manualOverrideMode === 'admin_force'
                            ? manualForceSub1Id
                              ? 'bg-amber-50/80 border-amber-200 text-amber-950'
                              : 'bg-rose-50 border-rose-200 text-rose-800'
                            : manualOverrideMode === 'y1_y2_user'
                            ? manualForceSub1Id
                              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                              : 'bg-rose-50 border-rose-200 text-rose-800'
                            : manualOverrideMode === 'temp_t' || manualLeavePreview.canApply
                            ? 'bg-emerald-50/70 border-emerald-200 text-emerald-900'
                            : 'bg-rose-50 border-rose-200 text-rose-800'
                        }`}
                      >
                        {manualOverrideMode === 'temp_t' ? (
                          <div className="font-semibold">
                            외부 임시 대근(&apos;T&apos;)으로 표시하고 휴가를 저장합니다.
                          </div>
                        ) : manualOverrideMode === 'admin_force' ? (
                          manualForceSub1Id ? (
                            <div className="font-semibold">
                              관리자 강제 지정: {profileMap.get(manualForceSub1Id)?.name}님
                              {effectiveManualLeaveType === 'NW' &&
                              manualForceSub2Id &&
                              manualForceSub2Id !== manualForceSub1Id
                                ? ` (N) / ${profileMap.get(manualForceSub2Id)?.name}님 (W)`
                                : ` (${effectiveManualLeaveType === 'NW' ? 'NW' : 'E'} 대근)`}
                            </div>
                          ) : (
                            <div className="font-semibold">강제 지정할 대근자를 선택해 주세요.</div>
                          )
                        ) : manualOverrideMode === 'y1_y2_user' ? (
                          manualForceSub1Id ? (
                            <div className="font-semibold">
                              선택한 Y1/Y2 근무자({profileMap.get(manualForceSub1Id)?.name})를
                              NW(N/W) 대근으로 지정합니다.
                            </div>
                          ) : (
                            <div className="font-semibold">
                              선택 가능한 Y1/Y2 대근 근무자가 없습니다.
                            </div>
                          )
                        ) : manualLeavePreview.canApply ? (
                          <>
                            <div className="font-bold">자동 대근 계산 결과</div>
                            {manualLeavePreview.summaryLines.map((line, idx) => (
                              <div key={idx} className="text-[11px]">
                                - {line}
                              </div>
                            ))}
                          </>
                        ) : (
                          <div className="font-semibold">{manualLeavePreview.reason}</div>
                        )}
                      </div>
                    )}

                    <button
                      type="button"
                      disabled={
                        !isAdmin ||
                        submittingManualLeave ||
                        (manualOverrideMode === 'auto' && !manualLeavePreview?.canApply) ||
                        ((manualOverrideMode === 'admin_force' ||
                          manualOverrideMode === 'y1_y2_user') &&
                          !manualForceSub1Id)
                      }
                      onClick={handleSubmitManualLeave}
                      className="w-full rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-semibold py-2.5 text-xs transition disabled:opacity-40"
                    >
                      {submittingManualLeave ? '반영 중...' : '선택 근무자 휴가 저장'}
                    </button>
                  </>
                ) : (
                  <div className="rounded-xl p-3 text-xs border bg-slate-100 border-slate-200 text-slate-600 font-medium">
                    선택한 날짜({manualLeaveDate})의 해당일 근무는{' '}
                    <span className="font-bold">
                      {formatDayWorkStatusLabel(
                        manualCurrentDayShift,
                        manualCurrentBlockedShifts
                      )}
                    </span>
                    이므로 휴가 신청 대상이 아니며 조회 전용으로 표시됩니다.
                  </div>
                )}

                {/* 같은 칸에서 대근 불가(Y1, Y2) 함께 등록 (Admin 경고 확인 후 강제 저장 가능) */}
                <div className="pt-3 border-t border-slate-200 space-y-2.5">
                  <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                    <span className="flex items-center gap-1.5">
                      <Ban className="w-3.5 h-3.5 text-rose-600" />
                      선택 근무자·날짜 대근불가(Y1, Y2) 등록
                    </span>
                    <span className="text-[11px] font-medium text-slate-500">
                      {profileMap.get(manualLeaveUserId)?.name ?? ''} · {manualLeaveDate}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <select
                      value={manualBlockShift}
                      onChange={(e) => {
                        setManualBlockShift(e.target.value as BlockedOffShift);
                        setManualBlockErrorMsg(null);
                        setManualForceBlockConfirmed(false);
                      }}
                      disabled={!isAdmin}
                      className="rounded-xl border border-slate-300 px-2 py-2 text-xs bg-white disabled:bg-slate-100"
                    >
                      <option value="Y1">
                        {manualCurrentBlockedShifts.includes('Y1') ? 'Y1 대근불가' : 'Y1'}
                      </option>
                      <option value="Y2">
                        {manualCurrentBlockedShifts.includes('Y2') ? 'Y2 대근불가' : 'Y2'}
                      </option>
                    </select>

                    <input
                      type="text"
                      value={manualBlockReason}
                      onChange={(e) => setManualBlockReason(e.target.value)}
                      disabled={!isAdmin}
                      placeholder="대근불가 사유 (선택)"
                      className="col-span-2 rounded-xl border border-slate-300 px-3 py-2 text-xs disabled:bg-slate-100"
                    />
                  </div>

                  {manualBlockErrorMsg && (
                    <div className="rounded-xl p-3 text-xs border bg-rose-50 border-rose-200 text-rose-800 font-semibold flex items-start gap-1.5">
                      <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                      <span>{manualBlockErrorMsg}</span>
                    </div>
                  )}

                  <button
                    type="button"
                    disabled={!isAdmin}
                    onClick={handleAddManualUnavailableSub}
                    className={`w-full rounded-xl text-white font-semibold py-2 text-xs transition disabled:opacity-40 ${
                      manualForceBlockConfirmed
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-slate-800 hover:bg-slate-900'
                    }`}
                  >
                    {manualForceBlockConfirmed
                      ? '경고 확인 · 강제 대근불가 저장'
                      : '대근 불가 등록'}
                  </button>
                </div>
              </div>
            </section>
          )}
        </main>

        {/* 하단 탭 바 */}
        <nav
          className={`fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-md bg-white border-t border-slate-200 grid py-2 z-30 ${
            isViewer ? 'grid-cols-1' : isAdmin ? 'grid-cols-3' : 'grid-cols-2'
          }`}
        >
          <button
            type="button"
            onClick={() => setActiveTab('schedule')}
            className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold py-1 ${
              activeTab === 'schedule' ? 'text-indigo-600' : 'text-slate-500'
            }`}
          >
            <Calendar className="w-4 h-4" />
            근무표
          </button>

          {!isViewer && (
            <button
              type="button"
              onClick={() => setActiveTab('leave')}
              className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold py-1 ${
                activeTab === 'leave' ? 'text-indigo-600' : 'text-slate-500'
              }`}
            >
              <PlusCircle className="w-4 h-4" />
              휴가·대근
            </button>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => setActiveTab('admin')}
              className={`flex flex-col items-center gap-0.5 text-[11px] font-semibold py-1 ${
                activeTab === 'admin' ? 'text-indigo-600' : 'text-slate-500'
              }`}
            >
              <ShieldCheck className="w-4 h-4" />
              6개월 생성
            </button>
          )}
        </nav>
      </div>
    </div>
  );
}