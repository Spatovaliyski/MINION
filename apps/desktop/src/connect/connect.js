/* global connect, document */
const problem = document.getElementById('problem');
const show = message => {
  problem.textContent = message ?? '';
  problem.hidden = !message;
};

/** One choice at a time: it can take a while to start or to reach the other computer. */
const choose = async ask => {
  const controls = [...document.querySelectorAll('button, input')];
  show(null);
  for (const control of controls) control.disabled = true;
  try {
    show(await ask());
  } finally {
    for (const control of controls) control.disabled = false;
  }
};

connect.state().then(({ address, message }) => {
  document.getElementById('address').value = address;
  show(message);
});

document.getElementById('local').addEventListener('click', () => void choose(() => connect.useThisComputer()));

document.getElementById('remote').addEventListener('submit', event => {
  event.preventDefault();
  const address = document.getElementById('address').value;
  void choose(() => connect.useAnother(address));
});
