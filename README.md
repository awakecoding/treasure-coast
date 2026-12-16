# Treasure Coast

Sail toward any island to land automatically, then follow the landmark clue
on foot. Walk into the water to leave from that shore. Carry the finds home
to bank them and buy faster sails. There are no opponents or boat damage,
even in the bigger southern swells. A harbor
tow is always available from Pause, at the cost of half the unbanked haul.
Three map fragments reveal the hidden vault. Bank the vault haul to replay
while keeping your bank, sails and decorations.

Your boat dresses up automatically as you collect coins: gold rails at 80,
amber lanterns at 230, gilded sail borders at 470, a Star Compass crest at
970 and royal blue sails at 1,940. The harbor shows your next reward.
Treasure aboard counts right away, but a tow can cost you unbanked coins.
Banking your haul secures the decorations; buying faster sails keeps them.
Older saves get the 140 coins spent on a reinforced hull back automatically.

## Play

[Play Treasure Coast on GitHub Pages](https://awakecoding.github.io/treasure-coast/).

For development, install Node.js 22, then run from the project root:

```powershell
npm ci
npm run dev
```

Open the local address printed by Vite (normally `http://127.0.0.1:5173/`).
For a standalone static build, run:

```powershell
npm run build
python -m http.server 4319 --bind 127.0.0.1 --directory dist
```

Open `http://127.0.0.1:4319/`. If that port is in use, choose another port.
HTTP is required; do not open the file directly.
No account or network service is needed after loading.

- **Touch:** drag from the lower left to move and release to stop. Drag a
  little for precision or farther for speed. At sea, push up to sail, angle
  left or right to steer, or pull back to reverse. Slide up to **Cruise** and
  release to sail hands-free. Tap **Stop** or touch the movement area to brake.
  Ashore, drag in any direction relative to the camera, including sideways.
  Swipe the scene with your other thumb to steer or look around. Tap **2× speed**
  for fast travel. Landing or boarding resets both movement and speed.
- **Keyboard:** hold W/S or the up/down arrows to move, A/D or left/right
  arrows to turn, and release to stop. Hold Shift for fine turns and slower
  movement. Press E to dig, bank or open Harbor when available. Escape opens Pause. The visible arrows
  also work with a mouse or pointer.
- **Treasure hunt:** follow Warmer/Colder to the landmark first. At Twin Palm
  Cove, walk between the red-banded palms. When the clue changes, use your
  compass heading and pace count to follow it. Paces measure how far east
  or north you are from the landmark, not how far you have walked.
  If the count is right but you're off to one side, follow the signal's
  compass correction. Gold Dig and a full signal mean the chest is in reach.
  Leaving the island resets the trail, not your collected treasure.
- The boat slows near shore. Steer into the beach to land automatically or
  glide alongside to pass. Follow the star on the minimap to the landmark.
  Wade out a few steps to board facing open water, or turn back to stay ashore.
  After either crossing, center the thumbstick or lift your thumb before moving
  again. Use Bank or Harbor near the home harbor.
- **Wind and trim:** the trim button shows where the wind comes from, its
  strength, and your boat speed. Auto follows the wind. Tap the button or
  press **T** to cycle Auto, Close, Reach and Run. Matching the suggested
  setting manually is faster: use Close toward the wind, Reach across it,
  and Run with it behind you. A headwind slows you without stranding you.
  Currents push you off course while moving, but not when stopped.
- Use Chart for bearings and Pause for sound, reduced motion and harbor tow.
  Settings and the voyage are saved in browser-local storage when available.
- The north-up minimap stays visible while sailing and walking. Its shoreline
  shapes match the islands; H marks harbor and B your moored boat. Edge markers
  give bearings (T/S/L for the islands) without revealing buried caches. Select
  the minimap to open Chart. Both maps show the same north-up course. Follow
  the dashed line via the ringed buoys to the red X. An unscheduled landing
  keeps your plotted destination. Near a chart edge, steer in the indicated
  compass direction to return to open water.
- Clicking outside a desktop browser releases steering and camera drag without
  pausing the visible world. Hidden tabs save and suspend without advancing time;
  desktop play returns without a pause dialog. Mobile backgrounding retains its
  safety pause. Pause and Chart always suspend play until explicitly closed.

  Existing saves continue to use their original local database name. Browser
  storage is tied to its origin, so the GitHub Pages site does not share
  saves with localhost.

If a save is damaged the game attempts its last good backup. If neither copy
is readable, the original is left untouched until you explicitly reset it in
Pause. Browser settings or private mode can prevent persistence.

## Build

With Node.js 22 installed, run `npm ci`, then `npm run build`. The deployable
site is in `dist`. Run `npm test` for the deterministic expedition rules.
The `?quality=low` URL option reduces rendering cost; `?quality=high`
disables the automatic quality fallback. Actual device performance varies.
The sea uses six directional wave modes with stronger southern swells,
wind ripples, refracted shallows and crest foam. The boat samples the same
wave field. High detail adds planar reflections to the shared HDR sky.
This is a WebGL approximation, not an FFT ocean or fluid simulation.

See `CREDITS.md` and the generated `dist\licenses\` directory for asset provenance
and dependency license information.
The name and other release rights should be reviewed before any public release.

## Publishing

The [GitHub Pages workflow](.github/workflows/pages.yml) tests and builds
pull requests targeting `master` without publishing them. Each push to
`master` (including a merged pull request) publishes `dist` after the tests
and build pass. The repository's Pages source is **GitHub Actions**.

## Browser checks

The headless checks use an installed Google Chrome, or the executable specified
by `CHROME_PATH`. They use isolated browser contexts, never your normal profile.
After building, start `python scripts\static-server.py` in one terminal; it
serves `dist` on port 4320, at both `/` and `/treasure-coast/`. In another terminal:

```powershell
node scripts\static-smoke.mjs
node scripts\desktop-smoke.mjs
node scripts\touch-tablet-smoke.mjs
node scripts\save-navigation-smoke.mjs
node scripts\exploration-ui-smoke.mjs
```

`TEST_ORIGIN` overrides the origin for the static/exploration checks; `TEST_URL`
overrides the complete URL for the desktop, tablet and save checks. Captures
are written under the ignored `test-artifacts` directory.
