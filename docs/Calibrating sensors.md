# Calibrating sensors

## What it is

How to bring several temperature probes into agreement by putting them in one glass of water and
letting the server work out each one's offset. The offsets are applied to every reading from then
on, and the heater and CO₂ rules act on the corrected values. What an offset is and where it is
applied is in [Readings](Infrastructure/Readings.md#raw-and-calibrated); when to use the chip's own
offset instead is in [Hardware](Hardware.md#the-chips-offset-or-a-server-calibration).

## Before you start

- **Waterproof probes only.** A DS18B20 in a sealed stainless tube can go in water. An SCD4x board
  cannot: calibrate those against each other in still air, side by side, in the shade, with the
  enclosures closed.
- **Fix each SCD4x's own offset first**, as in
  [Hardware](Hardware.md#calibrating-the-scd41s-temperature-offset). A server offset is for the
  last few tenths, not for self-heating.
- **Do it on the leader**, the controller whose web app runs the rules. A follower refuses.
- **Expect the heater to change.** The rules act on the corrected reading from the next sample on.
  Do it when a step of a few tenths of a degree in the heater's input is safe, not on the coldest
  night.

## In a glass of water

1. Fill a glass or jug with water near the temperature the probes usually read, and let it sit
   until it stops changing. A thermos holds it steadier than a glass.
2. Put every probe in it, tips together, away from the sides. Stir once, then leave it.
3. Wait five minutes for the probes to settle. The readings on the Sensors page should stop moving
   together.
4. On the **Sensors** page, under **Calibrate in one medium**, choose **Temperature**, tick every
   probe in the glass and pick a window. Five minutes is a good default; one is enough for a quick
   check.
5. Pick the **reference**. _The mean of them all_ suits probes of one kind. If one probe is a
   trusted reference, such as a calibrated thermometer's probe, choose _Trust_ that one, and the
   others are brought to it.
6. Press **Start averaging** and leave the glass alone until the window ends.
7. Read the proposal. Each probe shows its average, its current offset and the proposed one.
   - **Settling** means a probe was still catching up with the others. Start again after a longer
     wait.
   - **Noisy** means a probe's readings jumped about. Check its wiring and its tip.
   - **Few samples** means a probe reported too little. Check it is reporting, or use a longer
     window.
   - **Beyond limit** means the offset is too big to be a calibration. That probe is faulty, or not
     in the glass.
8. Press **Confirm offsets**. The Sensors page and each node's page show the new offsets, and
   **Recent changes** lists what each replaced.

## Afterwards

- Put the probes back where they belong. Readings from now on carry the offsets; stored readings
  keep their values.
- To undo one, use **Clear** on its row; **Set by hand** types an offset directly, for one taken
  from a reference meter.
- Calibrate again after replacing a probe, or once a season, and look at **Recent changes** for a
  probe whose offset keeps growing.

## When to update this file

- The Sensors page's steps or wording change
- A new kind of probe, or a new metric, can be calibrated
