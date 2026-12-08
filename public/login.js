const form = document.querySelector('#login-form');
const username = document.querySelector('#username');
const password = document.querySelector('#password');
const button = form.querySelector('button');
const error = document.querySelector('#error');

form.addEventListener('submit', async event => {
  event.preventDefault();
  button.disabled = true;
  error.textContent = '';
  try {
    const response = await fetch('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: username.value, password: password.value })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Login gagal.');
    location.replace('/');
  } catch (cause) {
    error.textContent = cause.message || 'Login gagal.';
    button.disabled = false;
    password.focus();
  }
});
