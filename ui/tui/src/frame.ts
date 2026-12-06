// The rows the frame leaves free at the bottom of the terminal: none on
// the alternate screen (fullscreen), one in the scrollback, where Ink can't
// draw over a frame as tall as the screen; set by main.tsx before the
// first render
export const frame = { spare: 1 };
