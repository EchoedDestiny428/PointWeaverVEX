# PointWeaver

PointWeaver is a path editor for VEX V5 autons that writes code for [LemLib](https://github.com/LemLib/LemLib) (PROS 4 + LemLib 0.5) or [mikLib](https://github.com/EthanMik/mikLib) (VEXcode). It's the VEX version of [PointWeaverApp](https://github.com/TASRobotics/PointWeaverApp), the FRC path editor by the same author, and it looks and works like it:

- An **auton** is a folder of short **paths**. A path can be reused in many autons, and each use can be turned 180° for the other half of the field.
- Click and drag points on the Override (2026–27) field. A ghost robot drives the auton through PointWeaver's LemLib simulator.
- The **Output code** tab has the auton's code, ready to copy into the robot project.

There's nothing to open. Everything saves on its own (see [Files](#files)).

Most of the code it writes is plain LemLib. A few optional calls are extensions you add to your chassis yourself, or leave out; see [Using it with stock LemLib](#using-it-with-stock-lemlib). For mikLib, see [Code for mikLib](#code-for-miklib).

## Install

Build it yourself (see [Develop](#develop)), or get one of these from whoever builds it (they land in `release/`):

| File | What it is |
| --- | --- |
| `PointWeaver-Setup-<version>.exe` | Installer. Double-click it and PointWeaver lands in the Start menu. No admin rights needed. |
| `PointWeaver-<version>-portable.exe` | A single file that runs from anywhere, such as a USB stick or Downloads. It starts a little slower. |

The app isn't code-signed, so Windows may say *"Windows protected your PC"*. Click **More info → Run anyway**.

## Set up your robot

Open **Robot** (bottom left) and fill in the first group with your robot's numbers. The other two groups have working defaults.

| Group | What to set | Used for |
| --- | --- | --- |
| **Robot** | Size, track width, top speed, acceleration, braking, turn rate and turn acceleration, donut turn rate, and the **Claw** and **Goal** offsets | The ghost drives like your robot, and the offsets decide where the code stops at pins, loaders and goals |
| **LemLib (from your robot's code)** | The lateral kP, `horizontalDrift`, and the exit ranges from your `lemlib::ControllerSettings` | The ghost times moves the way LemLib ends them, so the estimated timeouts fit |
| **Code output** | **Library** (LemLib or mikLib), **Frame** (standard or 4253Z's), early exits, the settle before turns, timeout leeway, the loader push, and the optional log and mechanism calls | Which library and coordinates the code uses, how it ends moves, and what it includes |

Hover a field for what it means. The settings are saved to `settings.json` in the [data folder](#files) (the `robot` block), and anything not set there uses the defaults in `src/robot/config.ts` (`DEFAULT_ROBOT`):

| Setting | Default | Setting | Default |
| --- | --- | --- | --- |
| Width × length | 15 × 15 in | Claw offset (centre to claw) | 6.3 in |
| Track width | 11.2 in | Goal offset (centre to goal when touching) | 7.17 in |
| Top speed | 63 in/s | Lateral kP | 9.5 |
| Acceleration / braking | 250 / 84 in/s² | Stop / goal exit | 2 / 8 in |
| Turn rate / turn acceleration | 660 °/s / 1950 °/s² | Turn / donut exit | 1° / 1.5° |
| Donut turn rate | 100 °/s | Settle before turns | 150 ms |
| Timeout leeway | 100 ms | Loader push | 45/127 for up to 600 ms |
| Library | LemLib | Frame | Standard |

**Early exits** are written into the code so a stop doesn't wait for LemLib's exit ranges, which a real robot rarely settles inside: a move to a point, pin or loader ends 2 in before it and coasts the rest, and a move into a goal ends 8 in from the goal's centre and coasts in. Set one to 0 to wait for LemLib instead. A point's own **Exit** overrides the robot's.

## Tuning your robot

Tune in this order; each step depends on the one before it.

1. **Odometry.** Check the tracking wheel diameters and offsets and the IMU before anything else: push the robot around a measured square by hand and see that the printed pose comes back to where it started.
2. **Angular PID, then lateral PID.** Start with only kP (kI and kD at 0). Raise kP until the robot overshoots and wobbles, then add kD until the wobble stops; add a small kI only if it keeps stopping just short. Test the same motion over and over (90° and 180° turns, then 24 in and 48 in drives) and watch the error over time. LemLib's docs walk through its controllers.
3. **Exit conditions and timeouts.** Once a motion settles cleanly, set the small and large error ranges and their times, then copy them into the **LemLib** group under **Robot**.
4. **The ghost.** Measure the **Robot** group so the ghost drives like your robot:
   - top speed, acceleration and braking: drive straight at full power and read the logged velocity;
   - turn rate and turn acceleration: spin in place;
   - donut turn rate: time a 90° donut;
   - claw and goal offsets: measure on the robot.
5. **On the field.** Run the auton many times at a normal battery level and fix the motions that miss: slow the approach (**Slow down for the last**), give a point its own **Exit**, or add a pose reset against a goal. Logging every run to the SD card and comparing runs beats judging by eye.

The **Log** tab can also fit the ghost's speeds and turning to a real run, if your robot logs a telemetry CSV with the columns PointWeaver reads (a header row, then `time_ms`, `pose_x_in`, `pose_y_in`, `pose_theta_deg` and so on about every 10 ms; see `src/log/robotRun.ts`). With **Log marks** on, the code's `telemetry::mark` calls let it match each logged motion to its line.

## Use

1. Click **+** next to **Autons** and name it.
2. Click **+** next to **Paths** on the right, then **New path…**. The path goes into the auton and opens.
3. Double-click the field to add points. Point 0 is where the path starts, and the robot drives to each point after it.
   While you drag a point, the robot is drawn where that point puts it, in red if it would hit the wall.
4. The goals, pins and loaders glow. Drag or double-click a point near one and it snaps there (hold **Ctrl** to place it freely):
   - **Goal**: the robot's centre drives to the goal's centre. It clips into the goal, so the code then waits and calls `chassis.setPoseFromGoal` with `.distance` set to the **Goal** offset. That puts the robot back where it really is, against the goal. You can switch the reset off per point. The ghost does the same reset, so it jumps back out of the goal (a dashed hop on the field), and the next move starts from there. A path whose point 0 is at a goal starts the robot against it the same way. **Back against the goal** on point 0 puts the goal behind the robot (off: in front).
   - **Pin or loader**: the robot stops where its claw's centre is on the spot, the **Claw** offset in front of the robot's centre. The robot faces the point's heading, or else the way it drives in.
   - **Loader offsets**: not every field is built right. The manual centres each loader 12 in from the corner along its wall. Open the sliders on **Field** and type how far off each loader is on this field (0 = 12 in, +0.5 = 12.5 in, farther from the corner). The loader moves, and so does every point snapped to it. The **×** puts them all back to 0.
5. Click a point to edit it on the right. Turn its heading on, then choose what happens there:
   - **Drive into**: `chassis.moveToPose`, arriving at that heading.
   - **Turn**: `chassis.moveToPoint`, then `chassis.turnToHeading` in place.
   - **Donut**: `chassis.moveToPoint`, then `chassis.donut`, an orbit turn around the goal. Only at a goal.

   With the heading off, the point is a plain `chassis.moveToPoint`. Turns and donuts have their own timeout, separate from the move's.

   **Face the next point** uses the direction to the next point instead of a number. Turn becomes `chassis.turnToPoint`, Donut donuts until the robot faces it, and Drive into arrives facing it. When the next move is reversed, the robot's back faces it instead.
6. **Slow down for the last** (a slider on the point, or drag the diamond on the field) drives the last part of a move at **Slow max**.
7. Open the auton in the sidebar to see all of its paths. **+** at the top of its path list adds a path at the end, or drag one in from **Paths** on the left. Hover a path in the auton for **+**, which inserts a path right after it, and **×**, which takes it out of the auton (the path stays in the library). Drag rows to reorder them. Click ↻ on a path to turn that use 180° about the field centre.
8. Open **Output code** and click the copy button.

**Folders:** a path named `skills/start` is the path `start` in the folder `skills`. To put a path in a folder, drag it onto the folder, use its folder button, or rename it with a `/`. Double-click a folder to rename it: every path in it moves, and every auton follows.

Every path after the first starts by driving to its point 0, from wherever the path before it left the robot. It's skipped when the robot is already within 1 in, or when the path has **Set pose at start** on. Editing a path changes it in every auton that uses it, including the turned uses.

| Control | Action |
| --- | --- |
| Double-click the field | Adds a point (on a segment, it goes between those two points) |
| Drag a point / its heading handle | Moves it / turns it (it snaps to goals, pins and loaders; hold **Ctrl** not to, **Alt** to snap to the 6 in grid, **Shift** to turn in 15° steps) |
| Drag the diamond on a move | Sets where its slowdown starts |
| Scroll over the selected point | Turns its heading 5° |
| **Shift**-click a point | Deletes it |
| **Shift**-drag on the field | Selects a group to move together |
| Drag the field, scroll | Pans, zooms |
| **Space** | Plays or pauses the ghost |
| **Esc** | Deselects the point. With nothing selected, goes back to the whole auton |
| **Del** | Deletes the selected points |
| **↑ / ↓** | Selects the previous or next point |
| **Ctrl+Z / Ctrl+Y** | Undo / redo |
| **Ctrl+S** | Saves now (changes also save on their own) |
| **F / G / V** | Fit the field / 6 in grid / color the ghost trail by speed |

The toolbar shows the ghost's run time. It turns bold with a ⚠ when the run is over the limit (15 s, or 60 s with **Skills** on), or when a move hits its timeout.

## Output code

Each path becomes a function. A turned use gets a second function ending in `_rot180`. `run()` sets the start pose (point 0 of the first path) and calls the paths in order:

```cpp
void corner_rush() {
    chassis.moveToPoint(-28.3, 0.4, 2000);
    chassis.moveToPose(-24.2, -33.1, -90, 2000, {.forwards = false, .maxSpeed = 90});
}

void corner_rush_rot180() {
    chassis.moveToPoint(28.3, -0.4, 2000);
    chassis.moveToPose(24.2, 33.1, 90, 2000, {.forwards = false, .maxSpeed = 90});
}

void run() {
    chassis.setPose(-54.3, 0.4, 90);
    corner_rush();
    corner_rush_rot180();
}
```

Settings left at LemLib's default stay out of the call. Each point can set **Timeout** (ms), **Exit** (`earlyExitRange`, in), **Max** and **Min** speed (0–127) and **Reverse** (`forwards = false`). Leave a box empty to use the path's default; set the path's defaults with no point selected.

**Timeouts are estimated.** A timeout box left empty shows a greyed number: the ghost's time for that call, plus a quarter, plus the **Leeway** (under **Robot**), rounded up to 50 ms. That's what the code uses. Type a number to override it.

### Using it with stock LemLib

Most of the code is plain LemLib 0.5: `moveToPoint`, `moveToPose`, `turnToHeading`, `turnToPoint`, `waitUntil`, `waitUntilDone`, `cancelMotion` and `setPose`. A few calls are extensions that a stock LemLib `Chassis` doesn't have. Each one is written only when something asks for it:

| Call | Written when | To leave it out |
| --- | --- | --- |
| `chassis.setPoseFromGoal` | after every move into a goal (on by default) | turn off **Reset pose from goal** on each goal point |
| `chassis.donut` | a point's heading action is **Donut** | use **Turn** instead |
| `chassis.pushUntilStopped` | after a drive to a loader, and at a pin with **Push on at** set | set **Loader push** (under **Robot**) to 0, and leave **Push on at** empty |
| `telemetry::route`, `telemetry::mark` | **Log marks** (under **Robot**) is 1 | leave it at 0 (the default) |
| `macros::…` | **Mech code** (under **Robot**) is 1 and points have mechanism actions | leave it at 0 (the default) |

Or add your own versions of these to your chassis class: the code only needs the names and parameters shown in the output.

### Code for mikLib

Set **Library** (under **Robot**) to **mikLib** and the code is written for [mikLib](https://github.com/EthanMik/mikLib), a VEXcode template. The paths and the ghost stay the same; only the calls change:

| LemLib | mikLib |
| --- | --- |
| `chassis.setPose(x, y, h)` | `chassis.set_coordinates(x, y, h)` |
| `chassis.moveToPoint(x, y, ms, {...})` | `chassis.drive_to_point(x, y, {.direction = vex::directionType::fwd, ..., .timeout = ms})` |
| `chassis.moveToPose(x, y, h, ms, {...})` | `chassis.drive_to_pose(x, y, h, {...})` |
| `chassis.turnToHeading(h, ms, {...})` | `chassis.turn_to_angle(h, {...})` |
| `chassis.turnToPoint(x, y, ms, {.forwards = false})` | `chassis.turn_to_point(x, y, {.angle_offset = 180, ...})` |
| `.maxSpeed` / `.minSpeed` (out of 127) | `.max_voltage` / `.min_voltage` (volts out of 12) |
| `.earlyExitRange` | `.exit_error` |
| `chassis.waitUntil(d)`, `waitUntilDone()`, `cancelMotion()` | `chassis.wait_until(d)`, `chassis.wait()`, `chassis.cancel_motion()` |
| `pros::delay(ms)` | `wait(ms, msec)` |

mikLib's motions wait until they're done by default, so a motion only gets `.wait = false` when something has to run alongside it (a `wait_until` slowdown, a delay, a mechanism call). The code then calls `chassis.wait()` before the next motion, because mikLib doesn't queue motions the way LemLib does.

A few things work differently:

- **Frame**: mikLib's odometry uses compass headings, so mikLib code is always in the standard frame.
- **Donut**: mikLib has no orbit turn, so a donut point is written as `turn_to_angle`, turning in place. Use **Turn** instead for mikLib.
- **Goal reset**: written as a `chassis.set_coordinates` that puts the robot the **Goal** offset from the goal along its heading. There's no push into the goal first.
- **Loader and pin pushes**: written as `drive_with_voltage` for the push's full time, then `stop_drive(hold)`. mikLib can't push until the robot stops.
- **Ghost timing**: the ghost still drives with its LemLib model, so for mikLib's PID motions the estimated timeouts are close but approximate. Tune the **Robot** group from your robot as usual.

### Field frame

**Frame** (under **Robot**) picks the coordinates the code is written in:

- **Standard** (the default): (0, 0) is the field's centre, X and Y run from −72 to 72 in, +X from the blue wall toward red and +Y to blue's left as they face red. Heading 0 is +Y and turns clockwise, as LemLib and mikLib expect. On screen, +X is right and +Y is up.
- **4253Z's**: (0, 0) is the corner on blue's right as they face red, X and Y run from 0 to 144 in, and heading 0 faces red (+X), turning clockwise. This only lines up on a robot whose code converts it, as team 4253Z's does.

PointWeaver's own screen and paths always use 0 to 144; the frame only changes the numbers in the code.

## Files

Everything is plain JSON in a data folder; the folder button at the top left opens it. Each copy has its own:

| Run as | Data folder |
| --- | --- |
| From source | `data\` in the repo (git-ignored) |
| Portable exe | `PointWeaver data\` next to the exe |
| Installed | `Documents\PointWeaver\` |

```
<data folder>\
  autons\<name>.json   the paths an auton runs, in order: [{ "path": "corner rush", "rotate": true }, ...]
  paths\<name>.json    a path's points and LemLib settings (a path in a folder is paths\<folder>\<name>.json)
  settings.json        the robot settings and this field's loader offsets
  .app\                the window's cache (not when installed)
```

Autons refer to paths by name, so renaming a path in the app updates every auton that uses it. In a plain browser (`npm run dev`), everything is kept in the browser's storage instead.

Names use letters, numbers, spaces, `-` and `_`, but not Windows' reserved names (`con`, `nul`, `com1`, ...). On load, PointWeaver lists anything it skipped, and keeps an unreadable `settings.json` as `settings.unreadable-<time>.json`.

## Log tuning reports

If your robot logs to the SD card in WPILOG format with the keys in `src/log/keys.ts`, `npm run analyze -- <log.wpilog>` writes `<log>.report.md` and `<log>.signals.csv` next to the log, with findings for PID and odometry tuning. The files are standard WPILOG, so AdvantageScope can graph them too.

## Develop

Requires [Node.js](https://nodejs.org) 20 or newer.

```sh
npm install
npm run app
npm run dist
npm test
```

- `npm run app` builds and opens the desktop app.
- `npm run dist` builds `release/PointWeaver-Setup-*.exe` and `release/PointWeaver-*-portable.exe`. The packaged builds are Windows x64 only for now; `npm run dev` runs the editor in any browser.
- `npm test` runs the code generator, ghost, parser, simulator and log tests.

| Script | Does |
| --- | --- |
| `npm run dev` + `npm run app:dev` | Live-reloading UI inside the desktop shell (F12 opens DevTools) |
| `npm run dev` alone | The editor in a browser at http://localhost:5173, saving to browser storage |
| `npm run typecheck` | Checks the app, the Electron code and the CLI |
| `npm run analyze -- <log.wpilog>` | Writes the tuning report and signals CSV next to the log |
| `npm run sample` | Rebuilds `examples/sample.wpilog`, a synthetic match log of the built-in sample routine |

### Layout

```
electron/        desktop shell: window, storage in the data folder (main + preload)
src/
  App.tsx        the editor: sidebar, field, toolbar, right panel (React)
  editor/        autons and paths: types, path operations, code generator (LemLib, mikLib), ghost, storage
  features/      sidebar, field canvas and toolbar, point list, inspector, auton panel, code view
  hooks/         library state (undo, autosave), playback, theme
  components/    icons, number fields, toggles, menus
  core/          angles and 2D geometry
  field/         one file per season (override.ts)
  robot/         robot settings: DEFAULT_ROBOT and the Robot panel's fields
  program/       C++ reader -> AST -> C++ writer (the ghost runs the generated code through it)
  sim/           LemLib motions and scheduler
  log/           WPILOG reader and writer, telemetry CSV, tuning report, sample log
  project/       finds routines in a PROS project (used by the tests)
scripts/         CLI entry points (analyze, make-sample), built to dist-cli/
tests/           vitest suites
```

The look comes from [PointWeaverApp](https://github.com/TASRobotics/PointWeaverApp), the FRC version by the same author. `App.css` is its stylesheet, and `vex.css` adds the auton folders, tabs and code view.

### Extending

- **Your robot's defaults**: change `DEFAULT_ROBOT` in `src/robot/config.ts`. To add a setting, add it to `RobotConfig`, `DEFAULT_ROBOT` and `ROBOT_FIELDS` (its group decides where the Robot panel shows it).
- **New season**: add `src/field/<game>.ts` and register it in `src/field/index.ts`.
- **New LemLib call**: write it from the code generator in `src/editor/codegen.ts`. For the ghost to drive it, add it to `MOTION_COMMANDS` in `src/sim/commands.ts`.
- **New version**: bump `version` in `package.json`, then run `npm run dist`.

## License

Apache License 2.0. See [LICENSE](LICENSE).

PointWeaver writes code that calls [LemLib](https://github.com/LemLib/LemLib) and simulates its motions; LemLib itself is a separate project under its own MIT license.
