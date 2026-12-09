// The ProStreet WASM host currently exposes a DirectInput keyboard mailbox.
import { mapStandard } from './gamepad';
import {
  PAD_A, PAD_B, PAD_BACK, PAD_LB, PAD_RB, PAD_START, PAD_X, PAD_Y, PAD_DUP, PAD_DDOWN, PAD_DLEFT, PAD_DRIGHT,
  PAD_AXIS_LX, PAD_AXIS_LY, PAD_AXIS_LT, PAD_AXIS_RT,
} from './proto';

export function proStreetPadKeys(pad: Gamepad | null, allowUnmapped = false): Set<number> {
  const keys = new Set<number>();
  if (!pad?.connected || (pad.mapping !== 'standard' && !allowUnmapped)) return keys;

  const { buttons, axes } = mapStandard(pad);
  const pressed = (button: number) => (buttons & (1 << button)) !== 0;
  if (pressed(PAD_A)) keys.add(28); // Enter
  if (pressed(PAD_B) || pressed(PAD_BACK) || pressed(PAD_START)) keys.add(1); // Escape
  if (pressed(PAD_X) || pressed(PAD_Y) || pressed(PAD_LB)) keys.add(42); // Left Shift
  if (pressed(PAD_RB)) keys.add(57); // Space
  if (pressed(PAD_DUP) || axes[PAD_AXIS_LY] < -0.35 || axes[PAD_AXIS_RT] > 0.25) keys.add(200);
  if (pressed(PAD_DDOWN) || axes[PAD_AXIS_LY] > 0.35 || axes[PAD_AXIS_LT] > 0.25) keys.add(208);
  if (pressed(PAD_DLEFT) || axes[PAD_AXIS_LX] < -0.35) keys.add(203);
  if (pressed(PAD_DRIGHT) || axes[PAD_AXIS_LX] > 0.35) keys.add(205);
  return keys;
}
