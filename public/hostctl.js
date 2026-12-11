// Shared presenter controls, used by the shared screen and the private console.
function hostNextLabel(s) {
  if (!s) return 'Next ▶';
  if (s.lobby) return 'Start ▶';
  const q = s.slide.type === 'quiz';
  if (q && s.phase === 'slide') return 'Open question ▶';
  if (q && s.phase === 'question') return 'Reveal answer ▶';
  return s.index === s.total - 1 ? 'Finish ▶' : 'Next ▶';
}
// Returns 'end' when the presenter is on the last slide and should confirm ending.
function hostNext(socket, s) {
  if (!s || s.ended) return;
  if (s.lobby) return socket.emit('host:lobby', { on: false });
  const q = s.slide.type === 'quiz';
  if (q && s.phase === 'slide') return socket.emit('host:start');
  if (q && s.phase === 'question') return socket.emit('host:reveal');
  if (s.index === s.total - 1) return 'end';
  socket.emit('host:goto', { index: s.index + 1 });
}
function hostPrev(socket, s) { if (s && !s.lobby && !s.ended && s.index > 0) socket.emit('host:goto', { index: s.index - 1 }); }
