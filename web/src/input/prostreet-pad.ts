// The ProStreet WASM host currently exposes a DirectInput keyboard mailbox.
import { mapStandard } from './gamepad';
import {
  PAD_A, PAD_B, PAD_START, PAD_DUP, PAD_DDOWN, PAD_DLEFT, PAD_DRIGHT,
  PAD_AXIS_LX, PAD_AXIS_LT, PAD_AXIS_RT,
} from './proto';

export function proStreetPadKeys(pad: Gamepad | null): Set<number> {
  const keys = new Set<number>();
  if (!pad?.connected || pad.mapping !== 'standard') return keys;

  const { buttons, axes } = mapStandard(pad);
  const pressed = (button: number) => (buttons & (1 << button)) !== 0;
  if (pressed(PAD_A)) keys.add(28); // Enter
  if (pressed(PAD_B) || pressed(PAD_START)) keys.add(1); // Escape
  if (pressed(PAD_DUP) || axes[PAD_AXIS_RT] > 0.25) keys.add(200);
  if (pressed(PAD_DDOWN) || axes[PAD_AXIS_LT] > 0.25) keys.add(208);
  if (pressed(PAD_DLEFT) || axes[PAD_AXIS_LX] < -0.35) keys.add(203);
  if (pressed(PAD_DRIGHT) || axes[PAD_AXIS_LX] > 0.35) keys.add(205);
  return keys;
}
