/** Desk clock. Tests on a forked chain shift it together with `evm_increaseTime`. */
let offsetMs = 0;
export const clock = {
  nowMs: () => Date.now() + offsetMs,
  now: () => Math.floor((Date.now() + offsetMs) / 1000),
  advance: (sec: number) => {
    offsetMs += sec * 1000;
  },
  set: (unixSec: number) => {
    offsetMs = unixSec * 1000 - Date.now();
  },
};
