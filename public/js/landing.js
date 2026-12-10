// Lightweight landing page check so CTA reflects active session if user is already signed in
(async () => {
  try {
    const res = await fetch('/api/auth/me', { credentials: 'same-origin' });
    if (!res.ok) return;
    const data = await res.json();
    const btn = document.getElementById('start-test-btn');
    if (data?.user && btn) {
      btn.textContent = 'Go to Dashboard';
    }
  } catch {
    // Non-fatal on landing page
  }
})();
