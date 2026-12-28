# BOXY WMS verification

Use only the made-up files in `sample/`, never real data. Last confirmed 27 December 2026.

## Start and test

    npm start    # http://localhost:4300, needs Node 24
    npm test     # 118 tests, 118 pass. Takes about 15 minutes

While the app runs, `curl localhost:4300/api/audit` must answer `[]`: every unit matches the ledger.

## Load the sample day

1. Data, then **Try made-up files**.
2. Choose Thu, Mar 5, 2026. The made-up files fill in 12 bays and 2 levels. Leave the rest: 6 aisles, 60 units a bin, 2.7 m, 5 m, shift starts 07:00.
3. **Open this day**.

Loading the files again must give the same figures, not double them.

| File | Rows | Accepted | Rejected | Units |
|---|---|---|---|---|
| Order lines | 4,726 | 4,726 | 0 | 16,359 |
| Deliveries | 155 | 155 | 0 | 7,308 |
| Stock | 160 | 160 | 0 | 9,947 |

March 5 has 420 orders and 4,244 units.

On the floor, 6 workers and 12 workers both end that day on 389 orders shipped, at every speed.

## Expected results

Use the Plan page's starting settings unless a row says otherwise.

**Floor, 6 workers, full shift**
- 389 shipped + 6 packed + 25 after the carrier left = 420 orders.
- Units balance: 9,947 opening + received - shipped + corrections = units in the building. The live floor ends within a few dozen units of 7,440, because its clock moves in uneven steps. One replay from the ledger: 9,947 + 1,403 - 3,858 - 56 = 7,436.
- The carrier truck says "Leaves at 14:30", not 7:30.

**Plan rule:** every crew and every mix works 40 simulated days that differ in orders (10% up and down) and in who is away (5% chance each), and has to reach the target on at least 35. So about 1 day in 8 may still fall short.

**Plan, this sample day:** 7 workers with or without carts. On the demo: 7 without, 6 with.

**Your building, usual shape and settings:** 300 of 300 orders on most shifts, a few less when a truck is full, 25 to 50 refills taking 2 to 4 hours with the waiting, two forklifts in use 30 to 50% of the shift, unloading included, 4 to 9% of the crew's time held up by traffic, and 500 to 535 of 640 pallet spaces in use. All three carrier trucks leave with every order planned for them, 55 to 95% full depending on the day. With 7 pallet spaces a truck, about 30 orders have no truck space and the trucks leave full.

**Service and cost, starting settings** ($25 a worker, $8 a forklift, $2 a packing table, an hour. Your building adds $5 a shift per 1,000 units of pick shelf, floor space, pallet racks and $100 a carrier truck):

| Case | Smallest crew for 98% | Cost a shift |
|---|---|---|
| Demo, 300 orders | 6 with carts, 7 without | $1,248, $1,448 |
| Your building, 300 orders | 7 either way | $2,976 |
| Shelves only, 4 pick aisles | 5 either way | $2,617 |
| 450 orders, 33 pallet spaces a truck | 8 either way | $3,176 |
| 450 orders, 14 spaces a truck | None: truck space. A fourth truck and 9 workers, one order a trip | $3,476 |
| Reach trucks | 7 either way | $3,027 |
| 8 pallet aisles of 30 bays and 7 levels, reach trucks, 6 pick aisles of 12 bays | 7 with carts, 8 without | $5,423, $5,623 |

Your building, 300 orders: 5 workers reach 95% for $2,576, and no crew reaches 99%: truck space is the limit. With a fourth truck, 5 workers reach 98% and 99% for $2,676.

**Cheapest mix, Your building, 300 orders:** 4 workers with carts, 1 forklift, 2 tables, shelves for 180, 4 carrier trucks, $2,432. It copes on 35 of 40 days, but on only 33 of 40 days the search never saw, so the tag says Failed recheck, not Feasible. With three trucks the cheapest was 6 workers and $2,696. Not every cheaper setup with four trucks has been run by hand. Shelves only: 4 workers with carts, 1 forklift, 2 tables, shelves for 60, 1 carrier truck, $2,065, but only 32 of 40 new days.

**If a day goes wrong, starting settings:** Demo, 6 workers: 1 missing, 20% more orders or deliveries 120 minutes later, 40 of 40 each. Every job 25% slower, 30 of 40, takes 7. Your building, 7 workers: 1 missing 38 of 40, 1 forklift out 37, deliveries late 37. 20% more orders, 30 of 40: a fourth truck fixes it with the same crew, for $100. Every job 25% slower, 38 of 40.

**Floor plan, Your building:** 42 by 53.96 m, 2,266 square metres. With 7 workers and 2 forklifts, a moving forklift is within 2 m of someone for about 9 seconds a shift and within 1 m for about 2, people without a job included (46 and 17 before forklifts stopped for people who stand still).

**Data, step 3**

| Enter: workers, shipped, hours, finish | Job times | Expected |
|---|---|---|
| 4, 248, 25.9, 14:29 | Starting settings | Off by up to 18%: 292 shipped, 25.5 h, 14:23. Says job times are probably longer |
| 4, 248, 25.9, 14:29 | Pick 28, pick each unit 4, pack 65, pack each unit 5 | Within 4%: 238 shipped, 25.7 h, 14:26 |
| 12, 389, 77, 14:25 | Starting settings | Within 1%, but says this day cannot check your job times |
| 4, 248, 25.9, 06:59 | Any | Refused: the last order must be loaded after the shift starts |

The planner's and the replay's runs use fixed random seeds, so these figures repeat exactly. If one changes, find out why before you update it.

## Compare setups on the Plan page

1. **Find the right crew** with the usual settings. A card counts the seconds, then the run appears under Your runs: Yes, 7 workers, $2,976, 35 of 40.
2. Change Orders per shift to 400. The answer is marked **Old answer** and says what changed. Set it back to 300 and the mark goes.
3. Reload. The settings, the list and the last answer are still there.
4. Run a second setup, then press **Open** on the first. Its settings and its answer both come back.
5. Press **Set as baseline** on the run with the usual settings, then **Find the cheapest mix**. The mix says 3 fewer workers, $544 less, same days. After a reload the baseline is still first, and it stays when more than 12 runs are made.
6. Enter 5 workers you have today and press **Test today's crew**. After about 4 seconds: falls short, $2,576, 33 of 40. With 7 it is enough: $2,976 and 35 of 40, the same as the planner's row for 7.

## Bugs that got through once

`npm test` covers the first three, on time against complete, and the mark of a day's files. Check the others by eye.

- Replay a day with stock for only half the orders. The app must name stock as the cause.
- With one-second jobs, the 25% slower and faster replays must still change the result.
- Without a stock file, no items go missing.
- After a full day, the Orders page must name every order in its total, not only the ones it lists.
- On average, orders on time are never fewer than orders on time and complete.
- Runs of a loaded day belong to its files and layout: another file for the same day starts an empty list.
- On a real day, times of day are clock times, not time since the shift started.
- At 375 px, `document.documentElement.scrollWidth` must equal its `clientWidth`. The window's own width hides the fault, because it grows with the page.
- Make the window narrow, then wide again: the signs on the floor must not cover each other.

## Before release

- Seven pages in dark and light at 1366 px, and at 375 px: no sideways scrolling, contrast at least 4.5, no em dashes, no console errors. Colors and logo match `DESIGN.md`.
- Time: the demo takes about 13 s for the crew. Your building takes about a minute for the crew, under 2 minutes for the bad days and about 4 minutes for the cheapest mix. A loaded day with about 2,800 orders that no crew can finish takes about 105 s for the crew.

Not verified yet: a real warehouse day. Job times are guesses until one matches within 10%.

## Drone flight

Start a shift at 60x, then press Drone flight on the floor. Expected: the caption names one order and moves forward only (picking, picked, packed, on truck), usually within 90 seconds; the clock jumps ahead by hours while the order waits for its truck; Stop flight or a drag ends it and the speed goes back to the chosen one. With no shift running the captions name places only.

## People and trolleys on the floor

Start a shift with 10 people at 10x and watch the Racks and Packing views. Expected: people stand facing their shelf with the trolley beside them in the aisle, never under a rack; nobody stands in somebody else; packers stand at a table each; nobody waits inside the red HOLD cage; two forklifts waiting for one aisle queue behind each other. At 60x and faster, people who pass each other can still touch for a moment.

## Truck time on a loaded day

Load the sample files, open 2026-03-05 with 6 aisles, 12 bays and 2 levels, enter 6 workers you have today and test them. Expected: 31 of 40, $1,248, and 395 of the day's 420 orders count. Set that run as the baseline, let the carrier leave 0 minutes before the end and test again: 33 of 40, 408 orders count, and the list says 17 more shipped on average instead of comparing the runs on target.

## Five steps and payback

On the sample day, test 6 and then 7 workers you have today, and set the run of 6 as the baseline. Expected: steps 3 and 4 get a tick, and **Does it pay back?** says that 7 workers cost $50,000 more a year ($200 a shift, 250 shifts). Set the run of 7 as the baseline instead: no answer, because 6 workers miss the target, and step 5 stays open.

In Your building, test 10 and then 11 workers and set the run of 11 as the baseline. Expected for the run of 10: saves $200 a shift, or $50,000 a year, and a one-time cost of $40,000 pays back in about 10 months.

Empty the shifts, or enter -5 as the one-time cost. Expected: **No answer yet** and what to enter, never the answer for the number before.
