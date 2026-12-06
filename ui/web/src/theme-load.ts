// The colour scheme and theme kept up to date (theme.tsx), loaded once the
// page has rendered: index.html's scripts have applied both by then, so
// none of it is in the first load. main.tsx imports this, so it runs on
// the sign-in page too; the choices are on the sewr settings page
// (screens/settings.tsx).

setTimeout(() => void import('./theme.tsx').catch(() => {}));
