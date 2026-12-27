# BOXY WMS design

Taken from the BOXY planning app and its Figma file, "BOXY redesign concepts": *Direction and system* (brand), *Capacity · SMT* (settings beside the answer) and *Control tower* (cards and tags). The values live in the `:root` block of `public/style.css`.

## Brand
- Logo: the box robot, `public/logo.svg`. Never redraw or recolor it.
- Wordmark: BOXY, with "Warehouse simulator" under it.
- Type: IBM Plex Sans 400, 500 and 600, served by the app. Bin codes use a monospace font.
- Page titles and answers are large, weight 600 and tightly spaced. Page titles end in a cyan full stop.
- Two themes that follow the computer's setting: Mission Control (dark) and Daylight Ledger (light).

## Color means one thing
| Color | Meaning |
|---|---|
| Cyan, or teal in light | Working, good, the main button |
| Gold | Needs attention |
| Coral, or red in light | Short, cancelled or failed |
| Cardboard | Stock |
| Bright teal lid on a carton | Promised to an order |
| Grey | Waiting, or the comparison line |

Status always comes with words, never color alone. The time bar adds one blue, for walking.

## Making the simulation easy to follow
- The route strip shows the goods' journey in order: Receive, Put away, Pick, Pack, Load, Shipped. In your building, refills count under Put away. Full pallets are single wrapped blocks and pick shelves hold loose cartons, so bulk and pick look different at a glance. Forklifts are yellow and stand in their bay when nobody drives them. Wrapping counts under Pack. On the Loading page, solid teal is on the truck, outlined teal is in the lane, cardboard is still being filled or wrapped, and the number is the stop.
- The floor is a real 3D scene. `public/warehouse3d.js` builds it and the video uses it too; `public/floor3d.js` moves it. `public/figures3d.js` shapes the workers and trucks from the AI-made pictures in `public/art`. Neon marks walkways, shelves and packing in the dark theme only. It only shows what the simulator reports: cartons follow stock, trucks follow the doors and the carrier's clock.
- The number over a worker is the step they are on, so the strip is also the key to the floor. Grey people are waiting. People standing at one spot are spaced out so they can be counted.
- Each step shows what is waiting, who is on it and, if it is held up, why.
- Plan keeps every run in a list, so setups can be compared. Each answer opens with feasible or not and three figures, then what each extra worker adds, then the two methods side by side, then the evidence.

## Shapes
Cards have 20px corners and a 1px line, with no shadow. Buttons and inputs have 10px corners. Tags are pills with a dot. One main button per group.
- Floor layout rules: nothing stands in front of a dock door, an exit, an extinguisher, on a walkway or in the forklift road. Walkways are green and fenced in yellow, and open only at a crossing or a gate. Parked forklifts keep their forks inside their own bay. The staff door leads past the protective gear to a green walkway, and everyone wears a hard hat and vest because the wall signs demand it. Forklift signs appear only where there are forklifts.
- Every stage has a numbered work station: computer, label printer and two scanner chargers. The red cage is the hold area; its label shows the units really on hold.
- Every bin carries its code and a real Code 128 barcode of it on the side facing its aisle, and every rack end carries the aisle and its bay numbers. Safety colours keep their usual meaning: blue = you must, yellow = watch out, green = the way to safety, red = fire or not allowed. Yellow lines mark aisles and the forklift road, stripes mark edges and places to keep clear. White paint and signs are toned down in the dark so they do not glow.
- The drone flight (`public/drone.js`) flies in acts and follows one real order: a slow rise, a dive through a dock door, a forklift at work, the picker with the order, packing, its truck, then the whole floor. While a shift runs it changes the shift speed: 10x beside people, 60x at packing, 960x while the order waits for its truck. Landing gives the chosen speed back. Captions only say what the shift reports about that order. With no shift running it flies the same places without an order. It stays above head height and clear of the racks in every layout. Signs give way to one line of live text and film bars. Only lights glow, never white paint or cartons, and only in dark mode.
