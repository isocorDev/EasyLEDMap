# 3D capture: design

Status: stages 1 and 2 are built (sequencer, video import, per-view detection). Stages 3 to 5
are planned.

The goal is a real x, y, z position for every LED on a 3D object, such as a string of bullet
bulbs on a Christmas tree, measured from ordinary phone video. The 2D photo tools stay as they
are. 3D capture is its own page, `capture3d.html`, that shares the app's look and its
no-dependency, runs-offline approach.

## How a capture works

1. Put the phone on a tripod. Lock focus and exposure low enough that a lit bulb is a small dot.
2. Start recording, then press **Run** in the tool. The tool drives WLED through a fixed
   sequence: dark, a full flash, dark, then one LED at a time, then dark and a closing flash.
3. Stop recording. Move the tripod to the next angle and repeat. Each angle is a **view**.
4. Attach each video to its view. The tool finds the flashes, works out when every LED was lit,
   and finds the bulb in those frames.
5. (Planned) The solver turns the views into 3D positions.

### The sequence

| Phase | Default length | Purpose |
|---|---|---|
| Lead-in dark | 1.5 s | Background frame |
| Start flash, all on | 1.0 s | Sync: its rising edge is time zero |
| Dark | 1.0 s | Dark reference for subtraction |
| One LED per step | 300 ms each | Index `i` is lit in step `i` |
| Dark | 1.0 s | |
| End flash, all on | 1.0 s | Second sync: checks for drift |
| Dark | 0.5 s | |

200 LEDs at 300 ms is about 66 s per view.

While it runs, the sequencer logs when every command was acknowledged. The log is stored in the
view, so decoding uses real times and not the nominal schedule. A video with no log (sequence run
some other way) is decoded on the nominal schedule.

### Talking to WLED

The tool sends JSON to WLED's `/json/state` over HTTP, and falls back to the WebSocket at `/ws`
if HTTP is refused. Before the run it saves WLED's state, and it puts that state back when the
run ends or is stopped. Single LEDs are set with the segment `i` (individual LED) field, with
the segment frozen so the effect does not overwrite it. Indexes are WLED's global index, so a
tree wired as two 100-LED runs must already show up in WLED as one continuous 0 to 199.

Things that change WLED's index order break the map and the tool warns about them: a reversed
or mirrored segment, grouping or spacing above 1, and an active `ledmap.json`.

Browsers block plain `http://` requests from an `https://` page, so the sequencer cannot run from
the GitHub Pages copy. It runs from the single-file `dist/easyledmap-3d.html` opened from disk,
or from a local server. Chrome may ask to allow access to devices on the local network. Video
import and detection work anywhere.

### Decoding a video

The video plays once at normal speed with `requestVideoFrameCallback`. Each frame is scaled to a
working size (long side 1920 px by default).

- A small copy of each frame gives a brightness trace. The two flashes are the two big plateaus.
  The start flash's rising edge ties video time to log time. The end flash checks drift: if it
  lands more than a quarter step from where the log says, the view is flagged.
- The dark frame is the median of the frames between the start flash and the first step.
- For each step, the frames in the middle of the step (35 to 85 percent of its length) are
  averaged, the dark frame is subtracted, and the bulb is the brightest compact blob. Its
  position is a brightness-weighted centroid, so it is sub-pixel.
- Each detection gets a confidence from its contrast and from how much brighter it is than the
  next blob in the frame. Reflections in windows and floors are the usual second blob. Low
  confidence means **missing**, not guessed.
- The all-on frame is kept as the view's background image.

Keep the tab visible while decoding: browsers stop delivering frames to hidden tabs.

## Camera advice

- One lens for every view. On iPhone, Settings > Camera > Record Video > Lock Camera stops it
  switching lenses. 0.5x is fine when the room is tight; the solver estimates distortion.
- Turn off Enhanced Stabilization and Action Mode. Stabilization warps each frame differently,
  which breaks the camera model.
- Settings > Camera > Formats > Most Compatible records H.264, which every browser can decode.
  HEVC often will not play in Chrome on Windows.
- 30 fps is enough. 4K gives more pixels per bulb and is decoded at the working size anyway.

## Sessions

A project holds **sessions**. Each session is a set of views of the object in one place. The
object is assumed not to move within a session.

Typical tree workflow:

1. Session "Pulled out": tree slid away from the windows, 5 or 6 views all the way round.
2. Session "In place": tree back in its spot, 2 or 3 front views with the windows in frame.

## Stage 3 (planned): solving one session

- Unknowns: each view's camera pose, a shared focal length and two radial distortion terms per
  lens, and each LED's 3D position.
- Matches are free: LED `i` in one view is LED `i` in every other view.
- Start from rough poses the user enters (angle round the object, distance, height), triangulate,
  then bundle adjust with Levenberg-Marquardt. About 6 cameras and 200 points is small enough for
  plain JS.
- Scale comes from one real measurement, such as the tree's height or two marked points.
- An LED seen in one view only gets its depth from a fitted cone (radius against height). An LED
  seen in none is interpolated along the string from its neighbours in index order.
- Each LED keeps a source: triangulated, cone, or interpolated, with its reprojection error.

## Stage 4 (planned): registering sessions and reference points

- Fit a rigid transform (rotation and translation, Kabsch with outlier rejection) from the full
  model onto the LEDs triangulated in the in-place session.
- LEDs measured in place keep those positions. The rest come from the full model, moved.
  LEDs that do not fit are flagged as moved.
- **Reference points**: click a point (a window corner) in two views of a session to triangulate
  it. They are exported with the LEDs, so effects like wind through a window use the same
  coordinates.

## Stage 5 (planned): exports

- CSV: index, x, y, z, source, error.
- FastLED: `x[]`, `y[]`, `z[]` arrays in wiring order, in a chosen integer or float range.
- TouchDesigner: a table DAT of positions, ready for a point SOP or a CHOP.
- WLED 2D fallback: the cylinder unwrap (angle round the axis against height) written as
  `ledmap.json`, so stock 2D effects wrap round the tree.
- Reference points in every export that has a place for them.
