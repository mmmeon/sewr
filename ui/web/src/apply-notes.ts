// What applying the staged changes does (core's apply-notes.ts) and where
// this page reaches the router, for the pending-changes bar, with the
// checks of the staged settings (core's preflight.ts; the review lists
// them all), and the checks of the router's health around an apply
// (core's health.ts), and what the bar says about an apply (core's
// views/apply-message.ts). Loaded on its own once something is staged or
// an apply shows (changes.tsx, shell.tsx), so the first page load doesn't
// carry it.

export { applyMessage, applyNotes, loadNetworkSite, preflightFindings, sampleHealth, stillWorksText, stoppedText } from '@sewr/core';
