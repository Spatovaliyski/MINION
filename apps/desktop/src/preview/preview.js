/* global preview, document, window, Image */
// The bar over the previewed app, and the marking of a picture of it. Only the picture is drawn on,
// here in MINION's own window, so the app can neither place a mark nor read the note.
const byId = id => document.getElementById(id);
const address = byId('address');
const status = byId('status');
const backButton = byId('back');
const markButton = byId('mark');
const marking = byId('marking');
const canvas = byId('shot');
const note = byId('text');
const addButton = byId('add');
const problem = byId('problem');

/** How far an arrow key moves the ring, as a share of the picture. */
const STEP = 0.01;
const BIG_STEP = 0.1;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

let shot = null;
let spot = null;
/** The address as last shown, so that what is being typed isn't overwritten by the same one. */
let current = '';

const say = (message, isProblem = false) => {
  status.textContent = message;
  status.title = message;
  status.classList.toggle('problem', isProblem);
};

const tell = message => {
  problem.textContent = message ?? '';
  problem.hidden = !message;
};

const show = state => {
  if (!state) return;
  if (state.address !== current) address.value = current = state.address;
  backButton.disabled = !state.canGoBack;
  markButton.disabled = !state.canMark || shot !== null;
  say(state.problem ?? state.hint, state.problem !== null);
};

/** The picture, with a ring round the spot. White under red shows on any page. */
const draw = () => {
  canvas.width = shot.naturalWidth;
  canvas.height = shot.naturalHeight;
  const context = canvas.getContext('2d');
  context.drawImage(shot, 0, 0);
  if (!spot) return;
  const radius = Math.max(14, Math.max(canvas.width, canvas.height) * 0.018);
  for (const [color, width] of [['#ffffff', radius * 0.5], ['#e00000', radius * 0.25]]) {
    context.strokeStyle = color;
    context.lineWidth = width;
    context.beginPath();
    context.arc(spot.x * canvas.width, spot.y * canvas.height, radius, 0, 2 * Math.PI);
    context.stroke();
  }
};

/** Back to the live app, forgetting the picture. The note stays until it was taken. */
const leave = () => {
  shot = null;
  spot = null;
  marking.hidden = true;
  addButton.disabled = true;
  tell(null);
  void preview.state().then(show);
};

byId('go').addEventListener('submit', event => {
  event.preventDefault();
  leave();
  void preview.go(address.value).then(refused => {
    if (refused) say(refused, true);
  });
});

backButton.addEventListener('click', () => {
  leave();
  void preview.back();
});

byId('reload').addEventListener('click', () => {
  leave();
  void preview.reload();
});

markButton.addEventListener('click', async () => {
  markButton.disabled = true;
  const picture = await preview.capture().catch(() => null);
  if (!picture) {
    markButton.disabled = false;
    return say('This page could not be captured. Try again in a moment.', true);
  }
  const image = new Image();
  image.onload = () => {
    shot = image;
    spot = null;
    marking.hidden = false;
    draw();
    note.focus();
  };
  image.src = picture;
});

const place = (x, y) => {
  const share = value => Math.min(1, Math.max(0, value));
  spot = { x: share(x), y: share(y) };
  draw();
  addButton.disabled = false;
};

canvas.addEventListener('click', event => {
  const box = canvas.getBoundingClientRect();
  place((event.clientX - box.left) / box.width, (event.clientY - box.top) / box.height);
});

// Without a mouse: the first key puts the ring in the middle, and the arrows move it from there.
canvas.addEventListener('keydown', event => {
  const arrow = ARROWS[event.key];
  if (!arrow && event.key !== 'Enter' && event.key !== ' ') return;
  event.preventDefault();
  if (!spot) return place(0.5, 0.5);
  if (!arrow) return;
  const step = event.shiftKey ? BIG_STEP : STEP;
  place(spot.x + arrow[0] * step, spot.y + arrow[1] * step);
});

byId('note').addEventListener('submit', async event => {
  event.preventDefault();
  if (!shot || !spot) return;
  addButton.disabled = true;
  tell(null);
  const refused = await preview.add({ picture: canvas.toDataURL('image/png'), note: note.value, ...spot });
  if (refused) {
    addButton.disabled = false;
    return tell(refused);
  }
  note.value = '';
  leave();
});

const cancel = () => {
  void preview.cancel().then(leave);
};
byId('cancel').addEventListener('click', cancel);
window.addEventListener('keydown', event => {
  if (event.key === 'Escape' && shot) cancel();
});

preview.onChange(show);
void preview.state().then(show);
