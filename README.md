# BOXY WMS

A warehouse simulator for anyone looking for a baseline: how many people, forklifts, packing tables and trucks a day needs, and what each change does to orders shipped and cost. You watch the shift run on a live 3D floor. Built in public by [AI Supply Chain Lab](https://www.youtube.com/@alainmatarSC).

All data in the demo is fictional. The app runs on your computer and sends nothing anywhere.

## Quick start

You need a computer with [Node.js](https://nodejs.org) 24 or later. You don't write any code, and there is nothing else to install.

1. On the [project page](https://github.com/ai-supply-chain-lab/boxy-wms), press **Code**, then **Download ZIP**, and unzip it.
2. Open a terminal in the unzipped folder, type `npm start` and press Enter. Keep that window open.

If you use Git:

```bash
git clone https://github.com/ai-supply-chain-lab/boxy-wms.git
cd boxy-wms
npm start
```

- **App:** open http://localhost:4300 in Chrome, which was used for testing.
- **Tests:** run `npm test`. It takes about 15 minutes.

## Run the day from the LinkedIn post

1. Open **Data** and press **Try made-up files**.
2. Press **Open this day**. Thursday, March 5, 2026 and its building are already filled in.
3. Set **Workers** to 12, choose how long the 8 hours should take, and press **Start shift**. It ends on 389 orders shipped.
4. Press **Start day again**, set **Workers** to 6 and start. It also ends on 389.
5. For the 40 days, open **Plan**, enter 6 under **Workers you have today** and press **Test today's crew**: 31 of 40 days on target. With 7 it is 37, and with 12 it is 39.

## What is in here

Three.js, which draws the 3D floor, is included in `public/vendor`.

- `wms.mjs`: the rules. Stock changes only by adding to the `moves` ledger.
- `demo.mjs`: simulated workers, the planner, and the first demo warehouse.
- `bulk.mjs`: the building you can shape, with pallets, pick shelves and refills.
- `yours.mjs`: reads your CSV files, checks every row and builds one real day in your layout.
- `day.mjs`: runs one simulated shift for the planner, in its own thread.
- `public/settings.js`: shift, building, truck and job-time settings.
- `server.mjs` and `public/`: the web app. The first demo is in `data/wms.sqlite`. Your files are kept apart, in `data/yours.json`.
- `sample/`: made-up files to try, and `make.mjs`, which writes them.

## Drone flight

On the Floor page, Drone flight follows one real order: picking, packing, staging and its truck. It slows down beside people and jumps ahead while the order waits for its truck. With no shift running it tours the building. The shift keeps running. Press Stop flight, or drag the picture, to take over. Full screen works with every view. Lights glow only in dark mode.

## Compare setups

Every answer on the Plan page says whether the setup is feasible and joins **Your runs**, the last 12 for each warehouse, or for each loaded day with its files and layout, with what you changed, the workers, the cost and the days on target. **Open** brings back a run's settings and its answer. **Set as baseline** keeps one run at the top and shows every other run against it: which settings changed, and how many workers, dollars and days on target more or fewer. A figure is left out when it cannot be compared, such as days on a different target. To start from where you are, enter **Workers you have today**, press **Test today's crew** and set that run as the baseline. It runs exactly that crew, enough or not. The other three buttons work out the crew that is needed. Settings and runs are kept in this browser only, so clearing the browser's data clears them. **Back to usual settings** resets the form, not the runs.

## Your building

The app opens with it. On the Plan page, under Your building, set the aisles, bays and levels for pallets and for pick shelves, or start from **Pallets and shelves** or **Shelves only**. The planner uses that shape, and **Show it on the floor** builds it. A new shape starts with fresh stock.

- It always has 120 products, and each needs a pick shelf.
- Pallet aisles need at least 300 spaces, or leave them out. A building aims to hold 15 days of sales. A smaller one holds less, so more orders wait for stock.
- Without pallet aisles, the shelves hold everything, fast sellers get several, and no order asks for a full pallet. So its crew cannot be compared one to one with a building that has pallets.
- **Forklift type**: counterbalance trucks need 3.85 m aisles and reach 5 pallet levels. Reach trucks need 2.9 m, reach 7 levels and cost 1.4 times as much an hour. Lifting a pallet takes 5 seconds for each level above the first.
- **Where fast sellers stand**: spread over the building, or nearest the packing tables.
- The cost of a shift includes floor space and pallet racks, spread over the shifts in a year. The planner does not search for the best shape: try a few and compare.

The first demo, with its saved stock and orders, is still under Warehouse at the top.

The usual shape has whole pallets of 480 in four bulk aisles, one per space, and one pick shelf per product in two low aisles. One order in twenty asks for full pallets, which come straight from bulk and skip the packing tables. Everything else is picked from the shelves. When a shelf runs low, or an order needs more than it holds, a worker brings full cartons from bulk.

The Plan page sets the shelf size, the refill level and the times for pallets and refills. It also sets the number of forklifts and their speed. Everything that goes in or out of bulk needs a forklift: a worker fetches one from its bay, keeps it while there is pallet work and parks it again. When all are taken, pallets wait and the others pick and pack.

A new shelf size counts at once, but goods already on a shelf stay until they are picked. Reset the warehouse or run a plan to start with shelves that fit.

Orders leave on carrier trucks, each with its own door, staging lane and departure time. Every truck visits two customers, or more when there are fewer trucks. A new order gets a pallet space on the truck to its customer, or else on another with room. If no truck has room it is not picked, and the Floor and Loading pages say so.

Packers put cartons on one open pallet per customer. When it is full, or nothing more is coming, it is wrapped at the machine and a forklift sets it down in its truck's lane. Full pallets off the racks go straight to the lane. Trucks load in the last hour before they leave, last stop first. An order counts as shipped once all its pallets are on the truck, and never leaves in part. What misses its truck waits for the next shift.

The Loading page shows every truck's spaces, stops and missing orders, and lets a supervisor move an order that is not on a pallet yet. The Plan page sets the number of trucks, their pallet spaces and the minutes between departures. Weight, how pallets fit inside a truck and driving routes are not simulated. Trucks always leave on schedule.

This warehouse starts fresh when the app restarts. Every worker can drive a forklift.

**Floor plan:** at both ends of the racks there is a 4 m forklift aisle and, beside it, a 1.2 m walkway, so every aisle has two ways out and a forklift can turn. People and forklifts keep to their own lines and their own gates, and meet only at marked crossings (the gates, the forklift bay and the wrapping machine), in the racks (one or the other, never both) and where a pallet changes hands. The forklift road to the doors is 4 m wide with a walkway along it that ends at an emergency exit on each side. 2.4 m stay clear between staged pallets and the truck doors. These are planning sizes. The US rules ask for "sufficient safe clearances" and give no width; the sizes here are wider than the old US advice (truck plus 0.9 m). Have a safety specialist check a real building against local rules.

**Ontario Regulation 851, read 26 December 2026 against this floor plan (not legal advice).** It sets no width for forklift aisles.

- Matches: fixed walkways at least 0.55 m wide (s. 17, here 1.2 m), barriers and signs where vehicles and people meet (s. 20), a rail height of 0.91 to 1.07 m with a middle rail (s. 14, here 1.04 m), forks down on parked forklifts (s. 58).
- Not shown, so arrange it in a real building: protection against falls at an open dock door (s. 13), racks that cannot tip or collapse (s. 45, 46) and whether they need an engineer's review before use (s. 7), a signaller where a driver cannot see the way ahead (s. 56), only competent drivers (s. 54), a yearly check of lifting equipment (s. 51), drinking water within 100 m (s. 132), a rest space from 10 workers (s. 135) and a place to eat from 35 (s. 136).
- Exits and extinguishers follow the Building Code and the Fire Code (s. 120, 123), which were not checked.

Traffic: a rack aisle, a gate, the way out of the forklift bay, the wrapping spot and a truck's lane are narrow, so a forklift needs one to itself while people can share. First come, first served. On the open floor a forklift stops for anyone walking or working in front of it, and everywhere one person works at a bay at a time. The time lost shows as "Held up by traffic". Forklifts also unload the delivery trucks, one at a truck. They pass each other freely on the open floor. Whoever has nothing to do goes to the break area, and whoever waits for a turn stands aside. The chargers for forklifts and hand scanners are only drawn: batteries never run low.

**Does it pay back?** appears under your runs once there is a baseline and another run. Pick a run, enter its one-time cost and how many shifts like this a year has, and it shows the yearly saving and how long the cost takes to pay back. It gives the reason instead when the pair cannot be compared: the run misses the target, ships clearly fewer orders, or has other orders or prices. It is a simple payback: no interest, tax or upkeep.

The five steps at the top of Floor, Plan and Data lead from your own files to that answer, and mark what is done.

## Replaying a real day

Open Data, choose your files, describe the building and open a day. Workers then handle those exact orders and deliveries. Step 3 replays the day three times with your real crew size and compares orders shipped, hours and finish time with what happened. It also says whether that day can check your job times at all.

What it does not know yet:

- Cost on the Plan page is workers, forklifts, packing tables, pick shelves, floor space, pallet racks and carrier trucks. Overtime is not in it, and the starting rates are guesses. The first demo and your own data leave out the building and the trucks.
- The planner works 40 simulated days. Orders go up and down by about 10% from day to day and each worker has a 5% chance of being away. Both can be changed. The floor shows a day with the exact number of orders and everyone in.
- **Find the cheapest mix** picks people, picking method, packing tables, forklifts, shelf size and number of carrier trucks that reach the target on at least 35 of 40 test days, then tries the answer on 40 new ones. When it falls short there, the run is marked Failed recheck, not feasible. The mix allows for busy days and absence as you set them, but not for job times that are longer than you entered.
- When truck space is the limit, the planner also tries one and two more carrier trucks and says what that costs.
- **See what a bad day does** takes the crew for a normal day through more orders, missing people, a forklift out of use, late deliveries and every job taking longer than entered, one at a time. It names the crew each would take, and the trucks when truck space is the limit. The slower jobs show how much the answer depends on job times that are still estimates. Each problem lasts the whole shift.
- The service target counts orders that leave on time. Orders with missing items count as on time; the share that is also complete is shown next to it.
- Job times are guesses until you enter your own on the Plan page. 2% missing items (with a stock file) and 5% damaged delivery lines are assumed.
- A bin holds one product. Climbing to higher levels takes no extra time.
- Orders after the carrier leaves are left out, not carried to the next day. Shifts cannot run past midnight.
- Up to 3,000 orders a day, 6,000 bins and 50 workers.

"Working as" has no password. Add a real login before letting other computers connect.

## The video

`video/` makes the LinkedIn video from the same 3D warehouse, with [Remotion](https://remotion.dev) (free for individuals and companies of up to three people). It needs Google Chrome; `video/remotion.config.js` has its path on a Mac.

```bash
cd video && npm install && node record.mjs && npm run render
```

`record.mjs` replays the sample day in the simulator, so every number in the video comes from a real run. The captions in `src/index.jsx` are typed by hand: check them against what `record.mjs` prints. The result is `video/out/boxy-6-vs-12.mp4`.

## License

Copyright (C) 2026 Alain Matar (AI Supply Chain Lab)

BOXY WMS is free software: you can redistribute it and/or modify it under the terms of the GNU Affero General Public License, version 3, as published by the Free Software Foundation. See [LICENSE](LICENSE) for the full text.

BOXY WMS is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.

If you run a modified version of BOXY WMS as a network service, the AGPL requires you to offer your users the source code of that version.

For a commercial license without the AGPL terms, contact AI Supply Chain Lab.

Three.js (MIT) and IBM Plex Sans (SIL Open Font License) keep their own licenses, in `public/vendor/THREE-LICENSE` and `public/IBM-PLEX-LICENSE`.
