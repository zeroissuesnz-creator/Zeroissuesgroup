'use strict';
(() => {
  const guide = document.getElementById('install-app');
  const button = document.getElementById('zi-install-native');
  const status = document.getElementById('zi-install-status');
  if (!guide || !button || !status) return;
  let promptEvent;
  const openGuide = () => {
    if (location.hash === '#install-app') {
      guide.open = true;
      guide.scrollIntoView({block:'start'});
    }
  };
  guide.open = location.hash === '#install-app';
  openGuide();
  addEventListener('hashchange', openGuide);
  addEventListener('beforeinstallprompt', event => {
    if (typeof event.prompt !== 'function') return;
    event.preventDefault();
    promptEvent = event;
    button.hidden = false;
  });
  button.addEventListener('click', async () => {
    if (!promptEvent) return;
    const event = promptEvent;
    promptEvent = null;
    button.hidden = true;
    status.hidden = true;
    try {
      const choice = await event.prompt();
      if (choice?.outcome === 'accepted') {
        status.textContent = 'Look for Zero Issues on your Home Screen.';
        status.hidden = false;
      }
    } catch {
      status.textContent = 'Use the browser menu and the steps below to add Zero Issues.';
      status.hidden = false;
    }
  });
  addEventListener('appinstalled', () => { promptEvent = null; button.hidden = true; });
})();
