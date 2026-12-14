(() => {
  'use strict';

  const dayMs = 86400000;
  const weekdays = '一二三四五六日';
  const groups = Array.from(weekdays, (day, id) => ({ id: String(id), label: `周${day}` }));
  groups.push({ id: 'week', label: '全周' }, { id: 'meeting', label: '会议' }, { id: 'focus', label: '学期重点工作完成情况' });
  const weekdayIndex = value => weekdays.indexOf(value === '天' ? '日' : value);
  const indexOfDate = date => (new Date(date).getUTCDay() + 6) % 7;
  const monday = date => date - indexOfDate(date) * dayMs;
  const iso = date => new Date(date).toISOString().slice(0, 10);

  function calendarDate(year, month, day) {
    if (!Number.isInteger(year) || year < 1900 || year > 9999) return null;
    const date = Date.UTC(year, month - 1, day);
    const check = new Date(date);
    return check.getUTCMonth() + 1 === month && check.getUTCDate() === day ? date : null;
  }

  function parseIso(value) {
    const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    return parts ? calendarDate(...parts.slice(1).map(Number)) : null;
  }

  function today() {
    const now = new Date();
    return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function readTime(value) {
    const text = value.normalize('NFKC').replace(/[‐‑‒–—－]/g, '-');
    const weekdayPattern = /(?:星期|礼拜|周)([一二三四五六日天])/g;
    const dates = [];
    const pattern = /(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*(?:日|号)?|\b(?:(\d{4})[-/.])?(\d{1,2})[-/.](\d{1,2})(?![\d:：])/g;
    const matches = [...text.matchAll(pattern)].filter(match => !/[:：\d]/.test(text[match.index - 1] ?? ''));
    matches.forEach((match, index) => {
      const suffix = text.slice(match.index + match[0].length, matches[index + 1]?.index);
      const weekday = /^\s*\(?\s*(?:周|星期|礼拜)([一二三四五六日天])/.exec(suffix);
      const date = { year: Number(match[1] ?? match[4]) || null, month: Number(match[2] ?? match[5]),
        day: Number(match[3] ?? match[6]), weekday: weekday ? weekdayIndex(weekday[1]) : null };
      dates.push(date);
      for (const later of suffix.matchAll(/(?:、|至|到|~|-|,|和)\s*(\d{1,2})\s*(?:日|号)(?!\s*月)/g)) {
        dates.push({ ...date, day: Number(later[1]), weekday: null });
      }
    });
    return { dates, weekdays: [...text.matchAll(weekdayPattern)].map(match => weekdayIndex(match[1])),
      allWeek: /全周|整周|贯穿本周|本周全天/.test(text) };
  }

  function candidates(date, reference) {
    const year = new Date(reference).getUTCFullYear();
    const years = date.year ? [date.year] : Array.from({ length: 7 }, (_, i) => year + i - 3);
    return years.map(year => calendarDate(year, date.month, date.day)).filter(value => value !== null);
  }

  function inferWeek(rows, reference = today()) {
    const votes = new Map();
    for (const { time } of rows) {
      for (const date of readTime(time).dates) {
        const options = candidates(date, reference);
        const matching = date.weekday === null ? [] : options.filter(value => indexOfDate(value) === date.weekday);
        const ranked = (matching.length ? matching : options).sort((a, b) => Math.abs(a - reference) - Math.abs(b - reference));
        if (!ranked.length) continue;
        const week = monday(ranked[0]);
        const weight = date.year ? 5 : matching.length ? 3 : 1;
        votes.set(week, (votes.get(week) ?? 0) + weight);
      }
    }
    return votes.size ? [...votes].sort(([a, countA], [b, countB]) => countB - countA || Math.abs(a - reference) - Math.abs(b - reference))[0][0] : monday(reference);
  }

  function suggest(row, week) {
    const { dates, weekdays, allWeek } = readTime(row.time);
    const problems = [];
    if (row.invalid?.length) problems.push(`请补全无法读取的字段（${row.invalid.join('、')}）`);
    const dayMatches = dates.map(date => {
      const options = candidates(date, week);
      return options.find(value => value >= week && value < week + 7 * dayMs) ?? null;
    });
    if (dates.some((date, index) => dayMatches[index] !== null && date.weekday !== null && indexOfDate(dayMatches[index]) !== date.weekday)) {
      problems.push('日期与填写的星期不一致');
    }
    if (dayMatches.some(value => value === null)) problems.push('有日期不在所选周内');
    const days = new Set([...dayMatches.filter(value => value !== null).map(indexOfDate), ...weekdays]);
    if (days.size > 1 || new Set(dates.map(({ year, month, day }) => `${year}-${month}-${day}`)).size > 1) {
      problems.push('含多个日期，默认按首个日期或星期归组');
    }
    if (row.category === '会议' || /会议/.test(row.task)) return { group: 'meeting', problems };
    if (allWeek) return { group: 'week', problems };
    if (dayMatches[0] != null) return { group: String(indexOfDate(dayMatches[0])), problems };
    if (!dates.length && weekdays.length) return { group: String(weekdays[0]), problems };
    if (!problems.length) problems.push('无法识别日期，请选择分组');
    return { group: null, problems };
  }

  const schedule = { groups, suggest, inferWeek, monday, iso, parseIso, dayMs };
  if (typeof module === 'object' && module.exports) module.exports = schedule;
  else window.WeeklySchedule = schedule;
})();
