export type WeekdayIndex = 0 | 1 | 2 | 3 | 4;

export type WeeklyMeeting = {
  day: WeekdayIndex;
  startMinute: number;
  endMinute: number;
};

export type CourseSection = {
  id: string;
  code: string;
  title: string;
  section: string;
  credits: number;
  meetings: WeeklyMeeting[];
};

export type WeeklyCommitment = {
  id: string;
  title: string;
  meetings: WeeklyMeeting[];
  effort: WeeklyEffort;
  source?: "sample" | "student";
};

export type WeeklyEffort = "light" | "moderate" | "high";

export type CourseConflict = {
  leftId: string;
  rightId: string;
  day: WeekdayIndex;
  startMinute: number;
  endMinute: number;
};

export type DailyLoad = {
  day: WeekdayIndex;
  occupiedMinutes: number;
};

export type CoursePlanAnalysis = {
  selectedCredits: number;
  selectedCourseCount: number;
  conflicts: CourseConflict[];
  dailyLoad: DailyLoad[];
  /** Every day that ties for the most occupied time, or none when nothing is scheduled. */
  busiestDays: WeekdayIndex[];
  busiestDayMinutes: number;
  lunchPressureDays: WeekdayIndex[];
  tightTransitions: number;
};

export const WEEKDAY_NAMES = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
] as const;

export const demoCourseSections: CourseSection[] = [
  {
    id: "cs-2500-a",
    code: "CS 2500",
    title: "Data Structures",
    section: "A",
    credits: 3,
    meetings: [
      { day: 0, startMinute: 540, endMinute: 615 },
      { day: 2, startMinute: 540, endMinute: 615 },
    ],
  },
  {
    id: "cs-5200-a",
    code: "CS 5200",
    title: "Algorithms",
    section: "A",
    credits: 3,
    meetings: [
      { day: 0, startMinute: 660, endMinute: 735 },
      { day: 2, startMinute: 660, endMinute: 735 },
      { day: 4, startMinute: 660, endMinute: 735 },
    ],
  },
  {
    id: "cs-5300-a",
    code: "CS 5300",
    title: "Database Systems",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 570, endMinute: 645 },
      { day: 3, startMinute: 570, endMinute: 645 },
    ],
  },
  {
    id: "is-6100-a",
    code: "IS 6100",
    title: "Human–Computer Interaction",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 780, endMinute: 855 },
      { day: 3, startMinute: 780, endMinute: 855 },
    ],
  },
  {
    id: "cs-5400-b",
    code: "CS 5400",
    title: "Machine Learning",
    section: "B",
    credits: 3,
    meetings: [
      { day: 0, startMinute: 690, endMinute: 765 },
      { day: 2, startMinute: 690, endMinute: 765 },
    ],
  },
  {
    id: "cs-5800-a",
    code: "CS 5800",
    title: "Computer Networks",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 690, endMinute: 765 },
      { day: 3, startMinute: 690, endMinute: 765 },
    ],
  },
  {
    id: "cs-5500-a",
    code: "CS 5500",
    title: "Software Engineering",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 900, endMinute: 975 },
      { day: 3, startMinute: 900, endMinute: 975 },
    ],
  },
  {
    id: "stat-5346-a",
    code: "STAT 5346",
    title: "Applied Statistics",
    section: "A",
    credits: 3,
    meetings: [
      { day: 0, startMinute: 780, endMinute: 855 },
      { day: 2, startMinute: 780, endMinute: 855 },
    ],
  },
  {
    id: "is-6400-a",
    code: "IS 6400",
    title: "Information Visualization",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 990, endMinute: 1065 },
      { day: 3, startMinute: 990, endMinute: 1065 },
    ],
  },
  {
    id: "math-5600-a",
    code: "MATH 5600",
    title: "Discrete Mathematics",
    section: "A",
    credits: 3,
    meetings: [
      { day: 0, startMinute: 600, endMinute: 650 },
      { day: 2, startMinute: 600, endMinute: 650 },
      { day: 4, startMinute: 600, endMinute: 650 },
    ],
  },
  {
    id: "comm-4100-a",
    code: "COMM 4100",
    title: "Technical Communication",
    section: "A",
    credits: 3,
    meetings: [
      { day: 1, startMinute: 480, endMinute: 555 },
      { day: 3, startMinute: 480, endMinute: 555 },
    ],
  },
  {
    id: "bus-4200-a",
    code: "BUS 4200",
    title: "Project Management",
    section: "A",
    credits: 3,
    meetings: [{ day: 4, startMinute: 810, endMinute: 960 }],
  },
];

export const demoWeeklyCommitments: WeeklyCommitment[] = [
  {
    id: "campus-commute",
    title: "Commute to campus",
    effort: "light",
    source: "sample",
    meetings: [
      { day: 0, startMinute: 495, endMinute: 525 },
      { day: 2, startMinute: 495, endMinute: 525 },
    ],
  },
  {
    id: "ta-hours",
    title: "TA office hours",
    effort: "moderate",
    source: "sample",
    meetings: [
      { day: 0, startMinute: 840, endMinute: 960 },
      { day: 2, startMinute: 840, endMinute: 960 },
    ],
  },
  {
    id: "research-shift",
    title: "Research shift",
    effort: "high",
    source: "sample",
    meetings: [{ day: 4, startMinute: 780, endMinute: 960 }],
  },
];

export const defaultSelectedCourseIds = [
  "cs-2500-a",
  "cs-5200-a",
  "cs-5300-a",
  "is-6100-a",
] as const;

const effortWeights: Record<WeeklyEffort, number> = {
  light: 0.28,
  moderate: 0.58,
  high: 0.9,
};

export function courseWorkloadForSlot(
  day: WeekdayIndex,
  slotStart: number,
  slotMinutes: number,
  selectedCourses: CourseSection[],
  commitments: WeeklyCommitment[],
) {
  const slotEnd = slotStart + slotMinutes;
  const contributions = [
    ...selectedCourses.flatMap((course) =>
      course.meetings
        .filter((meeting) => meeting.day === day)
        .map((meeting) => ({
          label: `${course.code} ${course.title}`,
          meeting,
          weight: 0.72,
        })),
    ),
    ...commitments.flatMap((commitment) =>
      commitment.meetings
        .filter((meeting) => meeting.day === day)
        .map((meeting) => ({
          label: commitment.title,
          meeting,
          weight: effortWeights[commitment.effort],
        })),
    ),
  ]
    .map((item) => ({
      ...item,
      overlap: Math.max(
        0,
        Math.min(item.meeting.endMinute, slotEnd) -
          Math.max(item.meeting.startMinute, slotStart),
      ),
    }))
    .filter((item) => item.overlap > 0);

  const load = contributions.reduce(
    (total, item) => total + (item.overlap / slotMinutes) * item.weight,
    0,
  );

  return {
    intensity: Math.round(Math.min(1, load) * 255),
    labels: contributions.map((item) => item.label),
  };
}

type MeetingOwner = {
  id: string;
  meeting: WeeklyMeeting;
};

function overlaps(left: WeeklyMeeting, right: WeeklyMeeting) {
  return (
    left.day === right.day &&
    left.startMinute < right.endMinute &&
    right.startMinute < left.endMinute
  );
}

function unionMinutes(meetings: WeeklyMeeting[]) {
  const sorted = [...meetings].sort(
    (left, right) => left.startMinute - right.startMinute,
  );
  let total = 0;
  let currentStart = -1;
  let currentEnd = -1;
  sorted.forEach((meeting) => {
    if (meeting.startMinute > currentEnd) {
      if (currentStart >= 0) total += currentEnd - currentStart;
      currentStart = meeting.startMinute;
      currentEnd = meeting.endMinute;
    } else {
      currentEnd = Math.max(currentEnd, meeting.endMinute);
    }
  });
  if (currentStart >= 0) total += currentEnd - currentStart;
  return total;
}

function largestLunchGap(meetings: WeeklyMeeting[]) {
  const lunchStart = 11 * 60 + 30;
  const lunchEnd = 14 * 60;
  const busy = meetings
    .filter(
      (meeting) =>
        meeting.startMinute < lunchEnd && meeting.endMinute > lunchStart,
    )
    .map((meeting) => ({
      start: Math.max(lunchStart, meeting.startMinute),
      end: Math.min(lunchEnd, meeting.endMinute),
    }))
    .sort((left, right) => left.start - right.start);
  let cursor = lunchStart;
  let largest = 0;
  busy.forEach((meeting) => {
    largest = Math.max(largest, meeting.start - cursor);
    cursor = Math.max(cursor, meeting.end);
  });
  return Math.max(largest, lunchEnd - cursor);
}

export function analyzeCoursePlan(
  selectedCourses: CourseSection[],
  commitments: WeeklyCommitment[],
): CoursePlanAnalysis {
  const owners: MeetingOwner[] = [
    ...selectedCourses.flatMap((course) =>
      course.meetings.map((meeting) => ({ id: course.id, meeting })),
    ),
    ...commitments.flatMap((commitment) =>
      commitment.meetings.map((meeting) => ({ id: commitment.id, meeting })),
    ),
  ];

  const conflicts: CourseConflict[] = [];
  for (let left = 0; left < owners.length; left += 1) {
    for (let right = left + 1; right < owners.length; right += 1) {
      if (owners[left].id === owners[right].id) continue;
      if (!overlaps(owners[left].meeting, owners[right].meeting)) continue;
      conflicts.push({
        leftId: owners[left].id,
        rightId: owners[right].id,
        day: owners[left].meeting.day,
        startMinute: Math.max(
          owners[left].meeting.startMinute,
          owners[right].meeting.startMinute,
        ),
        endMinute: Math.min(
          owners[left].meeting.endMinute,
          owners[right].meeting.endMinute,
        ),
      });
    }
  }

  const dailyMeetings = ([0, 1, 2, 3, 4] as WeekdayIndex[]).map((day) => ({
    day,
    meetings: owners
      .filter((owner) => owner.meeting.day === day)
      .map((owner) => owner.meeting),
  }));
  const dailyLoad = dailyMeetings.map(({ day, meetings }) => ({
    day,
    occupiedMinutes: unionMinutes(meetings),
  }));
  const busiestDayMinutes = Math.max(...dailyLoad.map(({ occupiedMinutes }) => occupiedMinutes));
  const busiestDays = dailyLoad
    .filter(({ occupiedMinutes }) => occupiedMinutes > 0 && occupiedMinutes === busiestDayMinutes)
    .map(({ day }) => day);
  const daysWithClasses = new Set(
    selectedCourses.flatMap((course) => course.meetings.map((meeting) => meeting.day)),
  );
  const lunchPressureDays = dailyMeetings
    .filter(
      ({ day, meetings }) =>
        daysWithClasses.has(day) && largestLunchGap(meetings) < 30,
    )
    .map(({ day }) => day);

  let tightTransitions = 0;
  dailyMeetings.forEach(({ meetings }) => {
    const sorted = [...meetings].sort(
      (left, right) => left.startMinute - right.startMinute,
    );
    for (let index = 1; index < sorted.length; index += 1) {
      const gap = sorted[index].startMinute - sorted[index - 1].endMinute;
      if (gap >= 0 && gap < 30) tightTransitions += 1;
    }
  });

  return {
    selectedCredits: selectedCourses.reduce(
      (total, course) => total + course.credits,
      0,
    ),
    selectedCourseCount: selectedCourses.length,
    conflicts,
    dailyLoad,
    busiestDays,
    busiestDayMinutes,
    lunchPressureDays,
    tightTransitions,
  };
}
