# Life Track — Specification

Standalone Home Screen web app (PWA). Hosted on GitHub Pages. Works offline.
Data lives on the device (IndexedDB). Each person signs into their own Google
account; the app writes their own Google Sheet and reads/writes their own
Google Calendar. No claude.ai dependency.

## Sections

| Section | Levels | Notes |
|---|---|---|
| **Goals** | Yearly goals → Quarterly sub-goals → Weekly sub-goals | Yearly holds goals only |
| **Traits** | Weekly | Character traits only; separate from Goals |
| **Tasks** | Daily, Weekly, Quarterly | Recurring, scheduled, or imported from calendar |
| **Gets** | Today, This Week, Waiting | Shopping list; anything bigger is a Goal |

The app opens to **Plan → Day → today**. Tab bar (left to right): **Goals · Plan · Lists**.
Goals includes this week's Traits; Lists holds Tasks and Gets (a Tasks | Gets switch).

**Header**: small logo, the period title (e.g. "January 2026"), a sync dot (green = synced,
pulsing = syncing, grey = not connected) that shows words only when something is wrong
("Sync issue", "Offline"); tap it to sync. Settings gear.

## Plan tab
- **Day / Week / Month** views (Month replaced Quarter).
- **Week strip** (Day and Week views): 7 days Sun–Sat with load dots (green = done, red = missed,
  dark = to do). Tap a day; swipe the strip to change weeks; "Today" chip returns. Swiping elsewhere moves
  one day (Day view) or one week (Week view).
- **Day view**:
  - **Hour-by-hour plan** on a true time grid: one row per hour, 6 AM–9 PM (stretched to fit anything
    earlier or later). **Every hour row is the same height**; a task's block is as tall as it is long
    (15 min = a quarter row, 30 min = half, 1 hr = a full row), so a 2-hour task spans two rows. Tasks that
    overlap — including ones at exactly the same time — sit side by side; a block widens into free space to
    its right. Narrow or short blocks show the title only (tap for details). Today: past hours dimmed, the
    current hour marked "now" with a red line at the current minute. Tap an empty part of a row to add a
    task at that hour (on the calendar).
  - **Anytime** (untimed) tasks: a strip of small chips labelled "Anytime" with a count, right after the
    current hour's row — the only part of the grid that grows to fit. A task running across the strip is
    drawn in two pieces, the second marked "(cont.)" (it moves down as the day goes on; other days: after the first row). Tap the circle to complete, tap the title for options (incl. Reschedule…),
    hold and drag to reorder or onto an hour. While dragging, an empty Anytime strip appears so a timed task
    can be dropped back to Anytime.
  - **Get today** (open gets) above the plan.
  - **Drag** (hold 0.4 s): from Anytime, the Backlog or an hour row onto an hour row gives it that time —
    top of the row = :00, then :15, :30, :45 going down; earlier hours today are allowed — and puts it on Google Calendar.
    Onto Anytime removes the time. Onto a day in the strip or month grid — or the **"Tomorrow →" spot**
    that appears on the right edge while dragging in Day view (the day after the one shown) — moves it
    to that day's **Anytime** (any set time is removed). Repeating weekly/quarterly tasks can't take a time by drag (edit them). Repeating daily
    tasks dragged to a time keep the time from then on.
  - **"← Yesterday · Done" spot**: while dragging one of today's tasks, a slim tab on the left edge marks it
    **done yesterday**. It asks what time it was done (default: its set time, else now's time of day). A
    one-off task moves back to yesterday as done (yesterday's "not done/moved" entry is replaced and the carry
    count drops); a repeating task records yesterday's instance as done and today's stays open. Also in the
    task's actions as "Done yesterday…". Not for calendar events or tasks that record a number.
  - **Past days** show the day's plan as a **grayed, read-only hour grid**: done tasks at their planned time
    (or "Done 3:10pm" at the time they were checked off), others marked "not done", "moved → Today", etc.,
    still in their planned slot when they had one. Items with no time sit in the Anytime strip. Other records
    (goal progress, sub-goals, gets) are listed under "Also recorded".
  - **Completed items stay where they are and turn gray** (struck through), in the hour rows and Get today.
    Tap the check again to undo.
  - **A checked-off Anytime task leaves the chips** and shows, grayed, in the hour grid at the minute it was
    checked off ("Done 8:00am", a 15-minute block). Undo puts it back in Anytime.
  - **Late items**: today, a timed task whose end time has passed without being checked off stays in its
    hour, shown in red with "not done", **and** as a red chip in Anytime marked with its time. Check off
    either one, or drag either to a later time (both update).
  - **Moving timed tasks**: hold a task in an hour row and drag it — within the same hour (top of the row =
    :00, then :15, :30, :45 going down) or to another hour, including earlier hours today (it then shows as not done until checked off). Its length is kept; the Google
    Calendar event moves with it.
  - **Set a time… / Change time…** in a task's options gives it a time without dragging.
  - Anytime chips wrap onto more lines (no sideways scrolling) so hold-and-drag works on iPhone.
- **Week view**: each day's items; completed ones grayed.
- **Month view**: calendar grid with dots per day; ‹ › change months; tap a day to open it.
- **Backlog drawer** (pull-up, above the tab bar, shows a count): this week's and this quarter's open
  weekly/quarterly tasks and sub-goals, plus this week's gets. Drag one onto a day or a time, or tap +
  to plan it on the selected day. **Planning** puts it on that day (one planned day per item); checking it
  off that day completes the item. If the day passes, the plan lapses and it returns to the Backlog (the sheet
  records "✗ (planned)"). Weekly tasks can be planned in their own week; sub-goals on any later day.
- **+ button** adds a task for the selected day (repeating tasks created this way start that day).
- **Two boxes on a row**: ✓ complete, and → **reschedule** (any day, week or quarter):
  - One-off task → a day / a week / a quarter; its level becomes that level.
    Weekly/quarterly tasks picking a day stay at their level and are planned on that day (moved to that
    day's period first if needed). A link that isn't valid at the new level is removed (toast says so).
  - Sub-goal → plan on a day, or move to a later period of its own level.
  - Repeating weekly/quarterly task → plan this period's instance on a day. Repeating daily and calendar
    tasks have no reschedule box.
  - Moving out of a current period is recorded as Moved on the sheet; not counted as carried.

## Lists tab
- **Tasks**: Today / This week / This quarter (completed ones behind a toggle), Repeating, Coming up.
- **Gets**: Get today / Get this week / Waiting.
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
- **End-of-day check-in**: from a time set in Settings (default 8 PM), Plan shows a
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

## Updates and offline
- Online, the app loads fresh files first (2.5 s timeout) and falls back to its saved copy; offline, the
  saved copy. Only complete, successful downloads are saved, and a new version is saved only if every file
  downloads correctly — so a half-published update can't break the app.
- The app checks for updates whenever it comes to the front and reloads into a new version once it takes
  over. Settings shows the version and has **Check for updates**.
- If the app doesn't start within a few seconds, a **Repair** screen appears: it clears only the saved app
  files (never your data) and reloads.

## Other
- One device per person.
- Reminders come from an iPhone Shortcut (App trigger, every app, Show Notification).
- Google sign-in may occasionally show "Reconnect Google"; nothing is lost meanwhile.

## Tabs
Left to right: Goals, Plan, Lists. The app opens on Plan.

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
