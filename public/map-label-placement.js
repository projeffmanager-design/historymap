(() => {
    'use strict';

    const overlaps = (a, b, gap = 0) => a.left < b.right + gap && a.right + gap > b.left
        && a.top < b.bottom + gap && a.bottom + gap > b.top;

    function createGrid() {
        const cells = new Map();
        const size = 64;

        function* keys(rect, gap = 0) {
            const lastColumn = Math.floor((rect.right + gap) / size);
            const lastRow = Math.floor((rect.bottom + gap) / size);
            for (let col = Math.floor((rect.left - gap) / size); col <= lastColumn; col++) {
                for (let row = Math.floor((rect.top - gap) / size); row <= lastRow; row++) yield `${col},${row}`;
            }
        }

        return {
            add(rect, owner, priority = Infinity) {
                const item = { rect, owner, priority };
                for (const key of keys(rect)) {
                    if (!cells.has(key)) cells.set(key, []);
                    cells.get(key).push(item);
                }
            },
            intersects(rect, owner, gap, minimumPriority = -Infinity) {
                for (const key of keys(rect, gap)) {
                    if (cells.get(key)?.some(item => item.owner !== owner
                        && item.priority >= minimumPriority && overlaps(rect, item.rect, gap))) return true;
                }
                return false;
            }
        };
    }

    function candidates(label, icon, zoom) {
        if (zoom < 10) return [[0, 0]];
        const gap = 5;
        const left = (icon?.left ?? (label.left + label.right) / 2) - label.right - gap;
        const right = (icon?.right ?? (label.left + label.right) / 2) - label.left + gap;
        const above = (icon?.top ?? label.top) - label.bottom - gap;
        const below = (icon?.bottom ?? label.bottom) - label.top + gap;
        const middle = icon ? (icon.top + icon.bottom - label.top - label.bottom) / 2 : 0;
        return [[0, 0], [right, middle], [left, middle], [0, above], [0, below],
            [right, above], [left, above], [right, below], [left, below]];
    }

    function apply(entries, container, zoom) {
        if (!entries.length) return;
        const viewport = container.getBoundingClientRect();
        const range = document.createRange();
        const labels = createGrid();
        const icons = createGrid();
        const measured = [];

        // Reset previous placements before reading any bounds. Visibility does
        // not change box sizes, so a hidden label can be measured on the next pass.
        for (const { label } of entries) {
            label.style.removeProperty('translate');
            label.removeAttribute('data-map-label-shifted');
        }

        for (const entry of entries) {
            const { label, icon, marker, priority } = entry;
            if (marker.style.visibility === 'hidden' || marker.style.display === 'none') continue;
            range.selectNodeContents(label);
            const bounds = range.getBoundingClientRect();
            const iconBounds = icon?.getBoundingClientRect();
            if (iconBounds?.width && iconBounds.height && overlaps(iconBounds, viewport)) icons.add(iconBounds, marker, priority);
            if (!bounds.width || !bounds.height || !overlaps(bounds, viewport, 48)) continue;
            const box = label.getBoundingClientRect();
            measured.push({
                ...entry, bounds, iconBounds: iconBounds?.width ? iconBounds : null,
                scaleX: box.width / label.offsetWidth || 1, scaleY: box.height / label.offsetHeight || 1
            });
        }

        measured.sort((a, b) => b.priority - a.priority);
        for (const { label, marker, bounds, iconBounds, scaleX, scaleY, textOnly, priority } of measured) {
            let placed = false;
            for (const [dx, dy] of candidates(bounds, iconBounds, zoom)) {
                const rect = { left: bounds.left + dx, right: bounds.right + dx,
                    top: bounds.top + dy, bottom: bounds.bottom + dy };
                const shifted = dx !== 0 || dy !== 0;
                if (!overlaps(rect, viewport) || labels.intersects(rect, marker, zoom < 8 ? 4 : 2)) continue;
                if (icons.intersects(rect, marker, shifted ? 2 : 0, shifted ? -Infinity : priority)) continue;
                if (shifted && iconBounds && overlaps(rect, iconBounds, 2)) continue;
                if (shifted) {
                    label.style.translate = `${dx / scaleX}px ${dy / scaleY}px`;
                    label.setAttribute('data-map-label-shifted', '');
                }
                labels.add(rect, label);
                placed = true;
                break;
            }
            label.toggleAttribute('data-map-label-collision', !placed);
            if (textOnly) marker.toggleAttribute('data-map-label-collision', !placed);
        }
    }

    window.MapLabelPlacement = { apply };
})();
