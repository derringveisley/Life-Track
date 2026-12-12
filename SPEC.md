# Life Track — Specification

Standalone Home Screen web app (PWA). Hosted on GitHub Pages. Works offline.
Data lives on the device (IndexedDB). Each person signs into their own Google
account; the app writes their own Google Sheet and reads/writes their own
Google Calendar. No claude.ai dependency.

## Sections (in this order everywhere except the opening screen)

| Section | Levels | Notes |
|---|---|---|
| **Goals** | Yearly goals → Quarterly sub-goals → Weekly sub-goals | Yearly holds goals only |
| **Traits** | Weekly | Character traits only; separate from Goals |
| **Tasks** | Daily, Weekly, Quarterly | Recurring, scheduled, or imported from calendar |
| **Gets** | Today, This Week, Waiting | Shopping list; anything bigger is a Goal |

The app opens to **Schedule → Day → today** (pending reviews/prompts first, then today's tasks and gets).
Tab bar: Schedule · Goals · Traits · Tasks · Gets.

## Schedule tab
- **Day / Week / Quarter** views. Swipe left/right (or ‹ ›) to move between periods; "Back to today" returns.
- **Today**: interactive, as before. **Future days**: what's due or planned (repeats, one-offs, scheduled,
  calendar events up to a week ahead, planned items); check-offs open on the day. **Past days**: read-only
  record of what happened (done with time and number, not done, moved, dropped…); metric corrections allowed.
- **Week**: "This week, any day" (weekly tasks, weekly sub-goals, weekly gets), then each day of the week.
- **Quarter**: "This quarter, any time" (quarterly tasks and sub-goals), then each week with a summary; tap to open.
- **+ on a day** lists open weekly and quarterly tasks and sub-goals for that day's week/quarter. Tapping one
  **plans** it onto that day (a reminder; one planned day per item). Checking it off that day completes the
  item itself. If the day passes, the plan lapses and the item stays open in its week/quarter. The sheet
  records it as missed that day ("✗ (planned)"); the app doesn't show that miss or count it in progress.
  Weekly tasks can be planned on days in their own week; sub-goals on any later day (they roll over).
  Or create a new task for that day (repeating tasks created this way start that day).
- Today's planned weekly/quarterly items appear in the day's **Tasks** list (no separate section).
- **Priority order**: hold a task in a day's Tasks list, then drag. Order is kept per day; done items sink.
- **Two boxes on a row**: ✓ complete, and → **reschedule** (any day, week or quarter):
  - One-off task → a day / a week (no set day) / a quarter (any time); its level becomes that level.
    Weekly/quarterly tasks picking a day stay at their level and are planned on that day (moved to that
    day's period first if needed). A link that isn't valid at the new level is removed (toast says so).
  - Sub-goal → plan on a day, or move to a later period of its own level.
  - Repeating weekly/quarterly task → plan this period's instance on a day. Repeating daily and calendar
    tasks have no reschedule box.
  - Moving out of a current period is recorded as Moved on the sheet; not counted as carried.
- **Logo**: a long-nosed bullet train in green brush strokes with a blue windshield, inside a blue-and-green ring, on white.

## Periods
- Day ends at local midnight (device clock).
- Week = Sunday–Saturday.
- Quarters = calendar (Q1 Jan–Mar …). Year = Jan–Dec.
- A week belongs to itself; quarter/year boundaries inside a week don't affect weekly items.

## Goals
- **Yearly goal**: title, plus optional **start → target** number and unit (e.g. 200 → 180 lbs).
  Progress is **manual**: once a day you record where you are; the bar is how far the latest
  entry is from start to target (clamped 0–100%). Each day's entry goes to the goal tab's
  **Progress** column ("194 lb · 30%"); re-entering a day overwrites it; changing the target
  recomputes the percentages. The goal also shows a tally of tasks completed for it this year.
- **End-of-day check-in**: from a time set in Settings (default 8 PM), Schedule shows a
  "Record today's progress" card for tracked goals without an entry. If a day is missed,
  the next day it asks about yesterday first. Skip dismisses that day. Entries can also be
  made or corrected from the goal page.
- **Quarterly sub-goal**: parent = a yearly goal.
- **Weekly sub-goal**: parent = a quarterly sub-goal or a yearly goal.
- Sub-goals must have a parent. Standalone things are tasks.
- Sub-goals are checked off manually.
- Unmet weekly and quarterly sub-goals **roll over automatically**.
- Unmet yearly goals: year-end review asks **Keep** (carry to next year) or **Drop**.
- Any goal/sub-goal can be **Dropped** (recorded) or **Deleted** (mistake, no record) at any time.
- Dropping/finishing a parent: sub-goals under a dropped parent are dropped too;
  recurring tasks set to "end with parent" stop; other tasks become standalone.
- Goal page shows the progress bar and chart (with target line), the tree, and a chart per metric.

## Traits
- Weekly only. Ends each week.
- Daily and weekly tasks can link to a trait.
- End-of-week review lists the trait's linked tasks (✓/✗ with times) and asks
  "How <trait> were you this week?" 1–5.
- When a trait ends: recurring linked tasks set to "end with parent" stop;
  non-recurring linked tasks moved forward become standalone.

## Tasks
- Levels: daily, weekly, quarterly.
- A task links to at most ONE parent:
  - daily → weekly sub-goal, quarterly sub-goal, yearly goal, or trait
  - weekly → quarterly sub-goal, yearly goal, or trait
  - quarterly → yearly goal
- **Recurring**:
  - daily tasks: specific weekdays, or every N days
  - weekly tasks: every week
  - quarterly tasks: every quarter
  - End: with parent / on a date / never (chosen per task)
- Missed recurring instance → recorded "Not done", no carry-over.
- **Completion time** recorded on every check-off.
- **Metric** (optional): task asks for a number when checked off (label, unit, optional target).
- **Scheduled** (optional): date + time + length (default 30 min) → event on the Goals calendar.
  Weekly/quarterly scheduled tasks also appear on that day's Today list.
- No late check-offs: done/not-done locks at midnight. Today's check-offs can be undone.
- Metric values can be corrected any time; the sheet updates.
- **Drop** = recorded. **Delete** = mistake, removes its records.

## Gets
- Today, This Week lists.
- **Waiting**: item + timer (3 days, 1 week, 2 weeks, 1 month, custom). When the timer
  ends, next app open asks "Still want <item>?" → Get today / This week / Wait longer / No.
  "No" is recorded as "Decided against".

## Review (runs on app open for every period that ended since last open)
Order: days → week → quarter → year. Covers multiple missed days.
- Recurring tasks not done → recorded ✗ automatically.
- Calendar-imported tasks not done → recorded ✗, no move options (calendar owns the date).
- Unfinished non-recurring daily tasks → Today / This week / This quarter / Drop.
- Unfinished weekly tasks → Next week / This quarter / Drop.
- Unfinished quarterly tasks → Next quarter / Drop.
- Unfinished today gets → Today / This week / Waiting / Drop.
- Unfinished weekly gets → Next week / Waiting / Drop.
- Weekly & quarterly sub-goals → roll over automatically (recorded).
- Traits → rate 1–5.
- Yearly goals → Keep / Drop.
- Expired waiting gets → Get today / This week / Wait longer / No.
- Every outcome is recorded; "Times carried" increments on each move.
- Moving a scheduled task forward clears its time and deletes its event.

## Google Calendar
- Import: every event from every calendar (today + next 7 days) becomes a daily task
  on its date with its time. Multi-day → one task per day. Skip declined events,
  holiday and birthday calendars, and the app's own Goals calendar.
- Imported tasks follow the calendar: moved event → task moves; deleted event →
  task removed unless already checked off. Imported tasks can't link to goals/traits.
- Write: scheduled tasks → events on a "Goals" calendar the app creates.
  App edits/moves/drops/deletes keep the event in sync. Dragging a one-off event in
  Google Calendar updates the task's time on next open (moving it to another
  week/quarter moves the task to that period). Checking off adds ✓ to the event title.
  Recurring scheduled tasks become a recurring event (series-level sync only).
- Sync runs when the app is open and online.

## Google Sheet (each person's own; created by the app)
Tab order: one tab per yearly goal (creation order) · Traits · Tasks · Gets · (hidden backup).
- **Goal tab**: row 1 banners, row 2 column names, then one row per date.
  Column A = date, B = Direct (items linked to the goal itself), then for each
  quarterly sub-goal: a banner over its "(direct)" column plus one column per weekly
  sub-goal under it. Weekly sub-goals directly under the goal follow, with no banner.
  A sub-goal keeps one column for its whole life.
- **Traits tab**: one row per trait per week: Week of · Trait · Rating · Done % · Tasks.
- **Tasks tab**: standalone + calendar tasks: Date · Daily · Weekly · Quarterly.
- **Gets tab**: Date · Today · This Week · Waiting decisions.
- Cells read like `15-min run ✓ 6:42am`, `Weigh-in ✓ 182.4 lb 6:58am`, `Call dentist ✗`,
  `Printer ink — Moved → Week (carried 2)`, `Dropped`.
- Writes on every check-off plus a final write when a period closes. Offline changes queue.
- Deleted goal → tab kept and renamed "<name> (deleted)". Renamed goal → tab renamed.
  Duplicate names → "<name> (2)".
- Hidden backup tab holds the full app state; **Restore** on a new phone.

## Other
- One device per person.
- Reminders come from an iPhone Shortcut (App trigger, every app, Show Notification).
- Google sign-in may occasionally show "Reconnect Google"; nothing is lost meanwhile.

## Tabs
Left to right: Goals, Schedule, Tasks, Gets, Traits. The app opens on Schedule.

## Reminders (Google Calendar alerts)
- Settings → Reminders (on by default). Needs the Google Calendar app with notifications allowed.
- **Scheduled (timed) tasks**: their event on the "Goals" calendar gets a popup alert
  (default 10 min before; choices: at start, 5, 10, 15, 30, 60 min). Done one-off tasks lose the alert.
- **Unscheduled tasks not done yet** (today's list, incl. planned items; not calendar imports):
  a separate "Life Track reminders" calendar gets a 5-minute event every N hours (default 3)
  between a from/to time (default 9 AM–9 PM), titled "3 to do: …" with the list in the notes,
  alert at start. Written for today + the next 2 days (future days list repeating/planned
  items), rewritten on each sync when the list changes; nothing is left once all are done.
- The reminder calendar is never imported back as tasks. Needs Apps Script version 2 (op `setNags`).

## Repeat options (daily tasks)
- **Days of week** (e.g. every Saturday), **Days of month** (pick any of 1–31, e.g. the 1st and
  15th; months without a chosen date such as the 31st are skipped), or **Every N days**.
- On the calendar, days-of-month repeats become a monthly rule on those dates (Apps Script v3).
