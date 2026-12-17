(function (root) {
  // Draws on a canvas with pointer events; toDataURL() returns '' until something is drawn.
  function create(canvas) {
    const context = canvas.getContext('2d');
    let drawing = false;
    let dirty = false;
    context.lineWidth = 2;
    context.lineCap = 'round';
    canvas.style.touchAction = 'none';
    const point = event => {
      const box = canvas.getBoundingClientRect();
      return [(event.clientX - box.left) * canvas.width / box.width, (event.clientY - box.top) * canvas.height / box.height];
    };
    canvas.addEventListener('pointerdown', event => {
      drawing = true;
      context.beginPath();
      context.moveTo(...point(event));
    });
    canvas.addEventListener('pointermove', event => {
      if (!drawing) return;
      context.lineTo(...point(event));
      context.stroke();
      dirty = true;
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(name => canvas.addEventListener(name, () => { drawing = false; }));
    return {
      clear() {
        context.clearRect(0, 0, canvas.width, canvas.height);
        dirty = false;
      },
      toDataURL: () => (dirty ? canvas.toDataURL('image/png') : '')
    };
  }

  root.SignaturePad = Object.freeze({ create });
})(window);
