import { isApp, shareFile, shareText } from './native.ts';
import type { SessionInfo } from '@net360/protocol';
import { joinUrl } from './api.ts';

/** "Wed, 11 Nov · 4:00 PM" in the viewer's own time zone (year added when it isn't this year). */
export function fmtWhen(ms: number): string {
  const d = new Date(ms);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  const day = d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
  const time = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${day} · ${time}`;
}

/** "4:00 PM" */
export const fmtTime = (ms: number) => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });

/** "Today", "Tomorrow" or "Wed, 11 Nov". */
export function fmtDay(ms: number): string {
  const d = new Date(ms);
  const today = new Date();
  const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === tomorrow.toDateString()) return 'Tomorrow';
  return d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** The viewer's time zone, e.g. "Asia/Karachi" (shown so nobody is confused across zones). */
export const zoneName = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || '';
  } catch {
    return '';
  }
};

/** "1 h 30 min", "45 min", "2 days 3 h" */
export function fmtSpan(ms: number): string {
  const min = Math.max(0, Math.round(ms / 60_000));
  if (min < 1) return 'less than a minute';
  const days = Math.floor(min / 1440);
  const h = Math.floor((min % 1440) / 60);
  const m = min % 60;
  if (days) return `${days} ${days === 1 ? 'day' : 'days'}${h ? ` ${h} h` : ''}`;
  if (h) return `${h} h${m ? ` ${m} min` : ''}`;
  return `${m} min`;
}

/** A live countdown: "02:14:05" under a day, else "2 days 3 h". */
export function countdown(ms: number): string {
  if (ms <= 0) return '00:00';
  const s = Math.floor(ms / 1000);
  if (s >= 86400) return fmtSpan(ms);
  const hh = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = s % 60;
  const p = (n: number) => String(n).padStart(2, '0');
  return hh ? `${p(hh)}:${p(mm)}:${p(ss)}` : `${p(mm)}:${p(ss)}`;
}

export const durationLabel = (min: number) => (min < 60 ? `${min} min` : min % 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min / 60} ${min === 60 ? 'hour' : 'hours'}`);

/** Hand someone the calendar file: a download on the web, Android's share sheet in the app. */
export async function openIcs(s: SessionInfo, name: string) {
  const url = icsUrl(s);
  if (url) await shareFile(new Blob([decodeURIComponent(url.slice(url.indexOf(',') + 1))], { type: 'text/calendar' }), name);
}

/** Local date and time for <input type="date"> and <input type="time">. */
export function toInputs(ms: number): { date: string; time: string } {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}

export function fromInputs(date: string, time: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const [y, mo, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const t = new Date(y, mo - 1, d, h, mi).getTime();
  return Number.isFinite(t) ? t : null;
}

/** The next whole half hour, at least 15 minutes from now. */
export function nextSlot(): number {
  const t = Date.now() + 15 * 60_000;
  const step = 30 * 60_000;
  return Math.ceil(t / step) * step;
}

/** The text a host sends to invite people. */
export function inviteText(s: SessionInfo): string {
  const thing = s.kind === 'class' ? 'class' : 'meeting';
  const lines = [`${s.teacherName} is inviting you to a Meeto360 ${thing}.`, '', `${s.subject}`];
  if (s.topic) lines.push(s.topic);
  if (s.state === 'scheduled' && s.startsAt) {
    lines.push(`Time: ${fmtWhen(s.startsAt)}${zoneName() ? ` (${zoneName()})` : ''}`);
    if (s.expiresAt) lines.push(`Duration: ${durationLabel(Math.round((s.expiresAt - s.startsAt) / 60_000))}`);
  }
  lines.push('', `Join: ${joinUrl(s.code)}`, `Code: ${s.code}`);
  return lines.join('\n');
}

/** "Add to Google Calendar" link for a scheduled meeting. */
export function googleCalendarUrl(s: SessionInfo): string | null {
  if (!s.startsAt || !s.expiresAt) return null;
  const iso = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: s.subject,
    dates: `${iso(s.startsAt)}/${iso(s.expiresAt)}`,
    details: `${s.topic ? `${s.topic}\n\n` : ''}Join on Meeto360: ${joinUrl(s.code)}\nCode: ${s.code}`,
    location: joinUrl(s.code),
  });
  return `https://calendar.google.com/calendar/render?${q}`;
}

/** An .ics file (Outlook, Apple Calendar) for a scheduled meeting. */
export function icsUrl(s: SessionInfo): string | null {
  if (!s.startsAt || !s.expiresAt) return null;
  const iso = (ms: number) => new Date(ms).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const esc = (t: string) => t.replace(/[\\,;]/g, (c) => `\\${c}`).replace(/\n/g, '\\n');
  const body = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Meeto360//EN', 'BEGIN:VEVENT',
    `UID:${s.id}@meeto360`, `DTSTAMP:${iso(Date.now())}`, `DTSTART:${iso(s.startsAt)}`, `DTEND:${iso(s.expiresAt)}`,
    `SUMMARY:${esc(s.subject)}`,
    `DESCRIPTION:${esc(`${s.topic ? `${s.topic}\n\n` : ''}Join: ${joinUrl(s.code)}\nCode: ${s.code}`)}`,
    `URL:${joinUrl(s.code)}`, `LOCATION:${esc(joinUrl(s.code))}`,
    'END:VEVENT', 'END:VCALENDAR',
  ].join('\r\n');
  return `data:text/calendar;charset=utf-8,${encodeURIComponent(body)}`;
}

/** Copy (or share on phones) an invite; resolves true when copied. */
export async function shareInvite(s: SessionInfo): Promise<boolean> {
  const text = inviteText(s);
  try {
    if (isApp) {
      await shareText(s.subject, text);
      return false;
    }
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
      await navigator.share({ title: s.subject, text });
      return false;
    }
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
