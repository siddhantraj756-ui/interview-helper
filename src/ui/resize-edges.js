document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('hubRoot') || document.body;
    // Transparent frameless windows don't reliably receive native resize hits.
    for (const edge of ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']) {
        const handle = document.createElement('div');
        handle.className = 'resize-edge';
        handle.dataset.edge = edge;
        handle.style.cursor = edge + '-resize';
        handle.addEventListener('pointerdown', event => {
            if (event.button !== 0 || !event.isPrimary || !window.electronAPI?.resizeOverlay) return;
            event.preventDefault();
            handle.setPointerCapture(event.pointerId);
            window.electronAPI.resizeOverlay({ phase: 'start', edge });
            handle.onpointermove = move => {
                if (move.pointerId !== event.pointerId) return;
                window.electronAPI.resizeOverlay({
                    phase: 'move', dx: move.screenX - event.screenX, dy: move.screenY - event.screenY,
                });
            };
            handle.onlostpointercapture = () => {
                handle.onpointermove = null;
                window.electronAPI.resizeOverlay({ phase: 'end' });
            };
        });
        root.appendChild(handle);
    }
});
