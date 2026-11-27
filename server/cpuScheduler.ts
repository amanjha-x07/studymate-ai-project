export type SchedulingAlgorithm =
  | 'fcfs'
  | 'sjf'
  | 'srtf'
  | 'priority_np'
  | 'priority_p'
  | 'round_robin';

export type PriorityDirection = 'lower_is_higher' | 'higher_is_higher';

export interface CpuProcessInput {
  pid: string;
  arrivalTime: number;
  burstTime: number;
  priority?: number;
}

export interface GanttSegment {
  pid: string;
  start: number;
  end: number;
}

export interface ProcessScheduleMetrics {
  pid: string;
  arrivalTime: number;
  burstTime: number;
  priority?: number;
  completionTime: number;
  turnaroundTime: number;
  waitingTime: number;
  responseTime: number;
}

export interface CpuScheduleResult {
  algorithm: SchedulingAlgorithm;
  gantt: GanttSegment[];
  executionOrder: string[];
  metrics: ProcessScheduleMetrics[];
  averageTurnaroundTime: number;
  averageWaitingTime: number;
  averageResponseTime: number;
  totalCompletionTime: number;
  contextSwitches: number;
  tieBreakRule: string;
}

export interface CpuScheduleInput {
  algorithm: SchedulingAlgorithm;
  processes: CpuProcessInput[];
  timeQuantum?: number;
  priorityDirection?: PriorityDirection;
  contextSwitchTime?: number;
}

const EPS = 1e-9;

function roundMetric(val: number): number {
  return Math.round((val + Number.EPSILON) * 1000000) / 1000000;
}

export function formatSchedulingNumber(val: number, decimals = 2): string {
  if (Math.abs(val - Math.round(val)) <= 1e-7) {
    return String(Math.round(val));
  }
  const fixed = Number(val.toFixed(decimals));
  if (Math.abs(fixed - Math.round(fixed)) <= 1e-7) {
    return String(Math.round(fixed));
  }
  return String(fixed);
}

export function normalizeSchedulingAlgorithm(raw: string): SchedulingAlgorithm | null {
  const s = raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  if (!s) return null;

  if (/\bfirst[\s-]*come|\bfcfs\b/.test(s)) {
    return 'fcfs';
  }
  if (/\bnon\s+preemptive\s+sjf\b|\bsjf\s*\(?\s*non\s+preemptive/.test(s)) {
    return 'sjf';
  }
  if (/\bsrtf\b|\bshortest\s+remaining|\bpreemptive\s+sjf\b|\bsjf\s*\(?\s*preemptive/.test(s)) {
    return 'srtf';
  }
  if (/\bsjf\b|\bshortest\s+job\s+first\b/.test(s)) {
    return 'sjf';
  }
  if (/\bround\s*robin\b|\brr\b/.test(s)) {
    return 'round_robin';
  }
  if (
    /\bnon\s+preemptive\s+priority\b|\bpriority\s*\(?\s*non\s+preemptive/.test(s)
  ) {
    return 'priority_np';
  }
  if (/\bpreemptive\s+priority\b|\bpriority\s*\(?\s*preemptive/.test(s)) {
    return 'priority_p';
  }
  if (/\bpriority\s+scheduling\b/.test(s)) {
    return 'priority_np';
  }
  return null;
}

function comparePidTieBreak(
  a: { arrivalTime: number; pid: string; inputIndex: number },
  b: { arrivalTime: number; pid: string; inputIndex: number }
): number {
  if (Math.abs(a.arrivalTime - b.arrivalTime) > EPS) {
    return a.arrivalTime - b.arrivalTime;
  }
  const numA = a.pid.match(/\d+/);
  const numB = b.pid.match(/\d+/);
  if (numA && numB) {
    const diff = Number(numA[0]) - Number(numB[0]);
    if (diff !== 0) return diff;
  }
  return a.inputIndex - b.inputIndex;
}

function isBetterPriority(
  candidatePriority: number,
  currentPriority: number,
  direction: PriorityDirection
): boolean {
  return direction === 'higher_is_higher'
    ? candidatePriority > currentPriority
    : candidatePriority < currentPriority;
}

export function solveCpuScheduling(input: CpuScheduleInput): CpuScheduleResult {
  const {
    algorithm,
    processes,
    timeQuantum,
    priorityDirection = 'lower_is_higher',
    contextSwitchTime = 0,
  } = input;

  if (!Array.isArray(processes) || processes.length === 0) {
    throw new Error('At least one process is required for CPU scheduling.');
  }
  if (!Number.isFinite(contextSwitchTime) || contextSwitchTime < 0) {
    throw new Error('Context switch overhead must be non-negative.');
  }
  if (algorithm === 'round_robin' && (typeof timeQuantum !== 'number' || !Number.isFinite(timeQuantum) || timeQuantum <= 0)) {
    throw new Error('Round Robin scheduling requires a positive time quantum.');
  }

  interface SimProcess {
    pid: string;
    arrivalTime: number;
    burstTime: number;
    priority?: number;
    inputIndex: number;
    remaining: number;
    firstStart: number | null;
    completionTime: number;
  }

  const procs: SimProcess[] = processes.map((p, idx) => {
    const pid = String(p.pid || `P${idx + 1}`).trim();
    if (!Number.isFinite(p.arrivalTime) || p.arrivalTime < 0) {
      throw new Error(`Invalid arrival time for ${pid}.`);
    }
    if (!Number.isFinite(p.burstTime) || p.burstTime <= 0) {
      throw new Error(`Invalid burst time for ${pid}.`);
    }
    if (
      (algorithm === 'priority_np' || algorithm === 'priority_p') &&
      (typeof p.priority !== 'number' || !Number.isFinite(p.priority))
    ) {
      throw new Error(`Missing numeric priority for ${pid}.`);
    }
    return {
      pid,
      arrivalTime: p.arrivalTime,
      burstTime: p.burstTime,
      priority: p.priority,
      inputIndex: idx,
      remaining: p.burstTime,
      firstStart: null,
      completionTime: 0,
    };
  });

  const gantt: GanttSegment[] = [];
  const executionOrder: string[] = [];
  let contextSwitches = 0;
  let lastPid: string | null = null;

  const pushSlice = (proc: SimProcess, start: number, end: number) => {
    if (end - start <= EPS) return;
    if (proc.firstStart === null) {
      proc.firstStart = start;
    }
    if (lastPid !== null && lastPid !== proc.pid) {
      contextSwitches += 1;
    }
    lastPid = proc.pid;

    const prevSeg = gantt[gantt.length - 1];
    if (prevSeg && prevSeg.pid === proc.pid && Math.abs(prevSeg.end - start) <= EPS) {
      prevSeg.end = roundMetric(end);
    } else {
      gantt.push({
        pid: proc.pid,
        start: roundMetric(start),
        end: roundMetric(end),
      });
      executionOrder.push(proc.pid);
    }
  };

  let currentTime = Math.min(...procs.map((p) => p.arrivalTime));
  let completed = 0;
  const total = procs.length;

  if (algorithm === 'fcfs' || algorithm === 'sjf' || algorithm === 'priority_np') {
    while (completed < total) {
      const ready = procs.filter((p) => p.remaining > EPS && p.arrivalTime <= currentTime + EPS);
      if (ready.length === 0) {
        const nextArrivals = procs
          .filter((p) => p.remaining > EPS)
          .map((p) => p.arrivalTime);
        currentTime = Math.min(...nextArrivals);
        continue;
      }

      ready.sort((a, b) => {
        if (algorithm === 'fcfs') {
          return comparePidTieBreak(a, b);
        }
        if (algorithm === 'sjf') {
          if (Math.abs(a.burstTime - b.burstTime) > EPS) {
            return a.burstTime - b.burstTime;
          }
          return comparePidTieBreak(a, b);
        }
        // priority_np
        const pa = a.priority!;
        const pb = b.priority!;
        if (Math.abs(pa - pb) > EPS) {
          return priorityDirection === 'higher_is_higher' ? pb - pa : pa - pb;
        }
        return comparePidTieBreak(a, b);
      });

      const chosen = ready[0];
      if (lastPid !== null && lastPid !== chosen.pid && contextSwitchTime > 0) {
        currentTime += contextSwitchTime;
      }
      const start = currentTime;
      const end = start + chosen.remaining;
      pushSlice(chosen, start, end);
      chosen.remaining = 0;
      chosen.completionTime = roundMetric(end);
      currentTime = end;
      completed += 1;
    }
  } else if (algorithm === 'srtf' || algorithm === 'priority_p') {
    let runningPid: string | null = null;

    while (completed < total) {
      const ready = procs.filter((p) => p.remaining > EPS && p.arrivalTime <= currentTime + EPS);
      if (ready.length === 0) {
        runningPid = null;
        const nextArrivals = procs
          .filter((p) => p.remaining > EPS)
          .map((p) => p.arrivalTime);
        currentTime = Math.min(...nextArrivals);
        continue;
      }

      const currentRunning =
        runningPid !== null ? ready.find((p) => p.pid === runningPid) ?? null : null;

      ready.sort((a, b) => {
        if (algorithm === 'srtf') {
          if (Math.abs(a.remaining - b.remaining) > EPS) {
            return a.remaining - b.remaining;
          }
          return comparePidTieBreak(a, b);
        }
        // priority_p
        const pa = a.priority!;
        const pb = b.priority!;
        if (Math.abs(pa - pb) > EPS) {
          return priorityDirection === 'higher_is_higher' ? pb - pa : pa - pb;
        }
        return comparePidTieBreak(a, b);
      });

      let chosen = ready[0];
      // Strictly better check: if tied with currently running process, keep current running process
      if (currentRunning && chosen.pid !== currentRunning.pid) {
        if (algorithm === 'srtf') {
          if (Math.abs(chosen.remaining - currentRunning.remaining) <= EPS) {
            chosen = currentRunning;
          }
        } else {
          if (
            !isBetterPriority(chosen.priority!, currentRunning.priority!, priorityDirection) &&
            !isBetterPriority(currentRunning.priority!, chosen.priority!, priorityDirection)
          ) {
            chosen = currentRunning;
          }
        }
      }

      if (lastPid !== null && lastPid !== chosen.pid && contextSwitchTime > 0) {
        currentTime += contextSwitchTime;
        // Re-evaluate after context-switch advance if needed next iteration
      }

      const futureArrivals = procs
        .filter((p) => p.remaining > EPS && p.arrivalTime > currentTime + EPS)
        .map((p) => p.arrivalTime);
      const nextArrival = futureArrivals.length > 0 ? Math.min(...futureArrivals) : Infinity;

      const slice = Math.min(chosen.remaining, nextArrival - currentTime);
      const start = currentTime;
      const end = start + slice;
      pushSlice(chosen, start, end);

      chosen.remaining = roundMetric(chosen.remaining - slice);
      currentTime = end;

      if (chosen.remaining <= EPS) {
        chosen.remaining = 0;
        chosen.completionTime = roundMetric(end);
        completed += 1;
        runningPid = null;
      } else {
        runningPid = chosen.pid;
      }
    }
  } else {
    // Round Robin
    const q = timeQuantum!;
    const sortedByArrival = [...procs].sort(comparePidTieBreak);
    const readyQueue: SimProcess[] = [];
    const inQueueOrDone = new Set<string>();

    const enqueueArrivalsUpTo = (t: number) => {
      for (const p of sortedByArrival) {
        if (!inQueueOrDone.has(p.pid) && p.remaining > EPS && p.arrivalTime <= t + EPS) {
          readyQueue.push(p);
          inQueueOrDone.add(p.pid);
        }
      }
    };

    enqueueArrivalsUpTo(currentTime);

    while (completed < total) {
      if (readyQueue.length === 0) {
        const remainingArrivals = sortedByArrival.filter((p) => p.remaining > EPS);
        currentTime = Math.min(...remainingArrivals.map((p) => p.arrivalTime));
        enqueueArrivalsUpTo(currentTime);
        continue;
      }

      const chosen = readyQueue.shift()!;
      if (lastPid !== null && lastPid !== chosen.pid && contextSwitchTime > 0) {
        currentTime += contextSwitchTime;
        enqueueArrivalsUpTo(currentTime);
      }

      const slice = Math.min(chosen.remaining, q);
      const start = currentTime;
      const end = start + slice;
      pushSlice(chosen, start, end);

      chosen.remaining = roundMetric(chosen.remaining - slice);
      currentTime = end;

      // Processes arriving at or before `end` enter queue BEFORE `chosen` is re-enqueued
      enqueueArrivalsUpTo(currentTime);

      if (chosen.remaining <= EPS) {
        chosen.remaining = 0;
        chosen.completionTime = roundMetric(end);
        completed += 1;
      } else {
        readyQueue.push(chosen);
      }
    }
  }

  const metrics: ProcessScheduleMetrics[] = procs.map((p) => {
    const completionTime = roundMetric(p.completionTime);
    const turnaroundTime = roundMetric(completionTime - p.arrivalTime);
    const waitingTime = roundMetric(turnaroundTime - p.burstTime);
    const responseTime = roundMetric((p.firstStart ?? p.arrivalTime) - p.arrivalTime);
    return {
      pid: p.pid,
      arrivalTime: p.arrivalTime,
      burstTime: p.burstTime,
      ...(p.priority !== undefined ? { priority: p.priority } : {}),
      completionTime,
      turnaroundTime,
      waitingTime,
      responseTime,
    };
  });

  const avgTat = roundMetric(
    metrics.reduce((acc, m) => acc + m.turnaroundTime, 0) / metrics.length
  );
  const avgWt = roundMetric(
    metrics.reduce((acc, m) => acc + m.waitingTime, 0) / metrics.length
  );
  const avgRt = roundMetric(
    metrics.reduce((acc, m) => acc + m.responseTime, 0) / metrics.length
  );
  const totalCompletionTime = roundMetric(
    Math.max(...metrics.map((m) => m.completionTime))
  );

  const tieBreakRule =
    algorithm === 'priority_np' || algorithm === 'priority_p'
      ? `${priorityDirection === 'higher_is_higher' ? 'Higher number = higher priority' : 'Lower number = higher priority'}; ties broken by earlier Arrival Time, then Process ID`
      : algorithm === 'round_robin'
        ? 'New arrivals up to slice end enter ready queue before re-enqueued running process; initial ties broken by Process ID'
        : 'Ties broken by earlier Arrival Time, then Process ID (keeping running process on equal remaining time in preemptive mode)';

  return {
    algorithm,
    gantt,
    executionOrder,
    metrics,
    averageTurnaroundTime: avgTat,
    averageWaitingTime: avgWt,
    averageResponseTime: avgRt,
    totalCompletionTime,
    contextSwitches,
    tieBreakRule,
  };
}

export interface ParsedCpuSchedulingQuestion {
  algorithm: SchedulingAlgorithm;
  processes: CpuProcessInput[];
  timeQuantum?: number;
  priorityDirection: PriorityDirection;
  contextSwitchTime: number;
  askedMetric:
    | 'awt'
    | 'atat'
    | 'ct_of_process'
    | 'wt_of_process'
    | 'tat_of_process'
    | 'ct_map'
    | 'wt_map'
    | 'tat_map'
    | 'order'
    | 'context_switches'
    | 'unknown';
  askedProcessId?: string;
}

export function isCpuSchedulingText(text: string): boolean {
  const lower = text.toLowerCase();
  const hasSchedulingKeyword =
    /\b(cpu\s+schedul|fcfs|first[\s-]*come|sjf|shortest\s+job|srtf|shortest\s+remaining|round\s*robin|priority\s+schedul|preemptive\s+priority|non[\s-]*preemptive\s+(?:priority|sjf)|gantt\s+chart|waiting\s+time|turnaround\s+time|time\s+quantum)\b/i.test(
      lower
    );
  const hasProcessRef = /\bP\s*1\b/i.test(text) && /\bP\s*2\b/i.test(text);
  return hasSchedulingKeyword && (hasProcessRef || /\b(arrival|burst|quantum|waiting|turnaround)\b/i.test(lower));
}

function parsePriorityDirectionFromText(text: string): PriorityDirection {
  const lower = text.toLowerCase();
  if (
    /(?:higher|larger|greater)\s+(?:the\s+)?(?:number|value|priority(?:\s+(?:number|value))?)\s*(?:means|is|=|indicates|,)?\s*higher\s+priority/i.test(
      lower
    ) ||
    /highest\s+(?:number|value)\s*(?:means|is|=|has)\s*highest\s+priority/i.test(lower)
  ) {
    return 'higher_is_higher';
  }
  return 'lower_is_higher';
}

function parseProcessesFromText(text: string): CpuProcessInput[] {
  const processes: CpuProcessInput[] = [];
  const seen = new Set<string>();

  // Pattern 1: Inline parenthesized or colon list:
  // e.g. "P1(AT=0, BT=5, Priority=3)", "P1: AT=0, BT=8, P=3", "P1 (Arrival=0, Burst=5)"
  const inlineRegex =
    /\b(P\d+)\s*(?:\(([^)]+)\)|:\s*([^\n.;]+))/gi;
  let match: RegExpExecArray | null;
  while ((match = inlineRegex.exec(text)) !== null) {
    const pid = match[1].toUpperCase();
    const details = (match[2] || match[3] || '').trim();
    const atMatch = details.match(/(?:AT|Arrival(?:\s*Time)?)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)/i);
    const btMatch = details.match(/(?:BT|Burst(?:\s*Time)?)\s*(?:is|of|=|:)?\s*(\d+(?:\.\d+)?)/i);
    const prMatch = details.match(/(?:Priority|Prio|Pr|P)\s*(?:is|of|=|:)?\s*(-?\d+(?:\.\d+)?)/i);
    if (btMatch && !seen.has(pid)) {
      seen.add(pid);
      processes.push({
        pid,
        arrivalTime: atMatch ? Number(atMatch[1]) : 0,
        burstTime: Number(btMatch[1]),
        ...(prMatch ? { priority: Number(prMatch[1]) } : {}),
      });
    }
  }

  if (processes.length >= 2) {
    return processes;
  }

  // Pattern 2: Markdown / whitespace table rows
  const lines = text.split('\n');
  let headerCols: string[] | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.includes('|')) {
      const cells = trimmed
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
      if (cells.every((c) => /^:?-{2,}:?$/.test(c))) continue;
      if (!headerCols && cells.some((c) => /process|pid/i.test(c))) {
        headerCols = cells.map((c) => c.toLowerCase());
        continue;
      }
      if (headerCols && cells.length >= 2 && /^P\d+$/i.test(cells[0])) {
        const pid = cells[0].toUpperCase();
        if (seen.has(pid)) continue;
        let at = 0;
        let bt = NaN;
        let pr: number | undefined;
        headerCols.forEach((h, idx) => {
          const val = Number((cells[idx] || '').replace(/[^\d.-]/g, ''));
          if (!Number.isFinite(val)) return;
          if (/arrival|\bat\b/.test(h)) at = val;
          else if (/burst|\bbt\b/.test(h)) bt = val;
          else if (/prio/.test(h)) pr = val;
        });
        if (Number.isFinite(bt) && bt > 0) {
          seen.add(pid);
          processes.push({
            pid,
            arrivalTime: Number.isFinite(at) ? at : 0,
            burstTime: bt,
            ...(pr !== undefined ? { priority: pr } : {}),
          });
        }
      }
    }
  }

  if (processes.length >= 2) {
    return processes;
  }

  // Pattern 3: Shorthand or prose "P1 BT=6, P2 BT=4, P3 BT=2" / "P1 burst time 6 ms"
  const allAtZero = /\ball\s+(?:arrival\s+times?|AT)\s*(?:=|are|is)\s*0\b/i.test(text);
  const shortRegex =
    /\b(P\d+)\s+(?:has\s+)?(?:BT|Burst(?:\s*Time)?)\s*(?:is|of|=|:)?\s*(\d+(?:\.\d+)?)/gi;
  while ((match = shortRegex.exec(text)) !== null) {
    const pid = match[1].toUpperCase();
    const bt = Number(match[2]);
    if (!seen.has(pid) && bt > 0) {
      seen.add(pid);
      processes.push({
        pid,
        arrivalTime: allAtZero ? 0 : 0,
        burstTime: bt,
      });
    }
  }

  return processes;
}

export function tryParseCpuSchedulingFromText(
  text: string
): ParsedCpuSchedulingQuestion | null {
  if (!isCpuSchedulingText(text)) return null;

  let algorithm = normalizeSchedulingAlgorithm(text);
  if (!algorithm) {
    if (/\btime\s+quantum\b|\bquantum\s*[:=]/i.test(text)) {
      algorithm = 'round_robin';
    } else if (/\bpriority\b/i.test(text)) {
      algorithm = /\bpreemptive\b/i.test(text) && !/\bnon[\s-]*preemptive\b/i.test(text)
        ? 'priority_p'
        : 'priority_np';
    } else {
      return null;
    }
  }

  const processes = parseProcessesFromText(text);
  if (processes.length < 2) return null;

  if (
    (algorithm === 'priority_np' || algorithm === 'priority_p') &&
    processes.some((p) => typeof p.priority !== 'number')
  ) {
    return null;
  }

  let timeQuantum: number | undefined;
  if (algorithm === 'round_robin') {
    const qMatch = text.match(/(?:time\s*quantum|quantum|tq)\s*(?:is|of|=|:)?\s*(\d+(?:\.\d+)?)/i);
    if (!qMatch) return null;
    timeQuantum = Number(qMatch[1]);
  }

  const csMatch = text.match(/context\s*switch(?:\s*overhead|\s*time)?\s*(?:is|of|=|:)?\s*(\d+(?:\.\d+)?)/i);
  const contextSwitchTime = csMatch ? Number(csMatch[1]) : 0;

  const lower = text.toLowerCase();
  let askedMetric: ParsedCpuSchedulingQuestion['askedMetric'] = 'unknown';
  let askedProcessId: string | undefined;

  const procQuestionMatch = text.match(/(?:waiting|turnaround|completion)\s+time\s+(?:of|for)\s+(P\d+)/i);
  if (procQuestionMatch) {
    askedProcessId = procQuestionMatch[1].toUpperCase();
  }

  if (/\b(?:average\s+waiting\s+time|\bawt\b|avg\.?\s*wt)\b/i.test(lower)) {
    askedMetric = 'awt';
  } else if (/\b(?:average\s+turnaround\s+time|\batat\b|avg\.?\s*tat)\b/i.test(lower)) {
    askedMetric = 'atat';
  } else if (/\b(?:how\s+many|number\s+of|total)\s+context\s+switches\b/i.test(lower)) {
    askedMetric = 'context_switches';
  } else if (askedProcessId && /\bcompletion\s+time\b/i.test(lower)) {
    askedMetric = 'ct_of_process';
  } else if (askedProcessId && /\bwaiting\s+time\b/i.test(lower)) {
    askedMetric = 'wt_of_process';
  } else if (askedProcessId && /\bturnaround\s+time\b/i.test(lower)) {
    askedMetric = 'tat_of_process';
  } else if (/\bcompletion\s+times?\b/i.test(lower)) {
    askedMetric = 'ct_map';
  } else if (/\bwaiting\s+times?\b/i.test(lower)) {
    askedMetric = 'wt_map';
  } else if (/\bturnaround\s+times?\b/i.test(lower)) {
    askedMetric = 'tat_map';
  } else if (/\b(?:execution\s+order|gantt\s+chart\s+order|order\s+of\s+execution)\b/i.test(lower)) {
    askedMetric = 'order';
  }

  return {
    algorithm,
    processes,
    timeQuantum,
    priorityDirection: parsePriorityDirectionFromText(text),
    contextSwitchTime,
    askedMetric,
    askedProcessId,
  };
}
