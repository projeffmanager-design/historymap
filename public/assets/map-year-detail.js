(() => {
    const panel = document.getElementById('year-detail-panel');
    const toggle = document.getElementById('year-detail-toggle');
    if (!panel || !toggle) return;
    const title = panel.querySelector('h2');
    const yearLabel = panel.querySelector('.year-detail-date');
    const astronomy = panel.querySelector('#year-detail-astronomy');
    const news = panel.querySelector('#year-detail-news');
    const countries = panel.querySelector('#year-detail-countries');
    const steps = [...panel.querySelectorAll('[data-year-step]')];
    const filter = panel.querySelector('#year-detail-phenomenon-filter');
    const finderStatus = panel.querySelector('#year-detail-finder-status');
    const finderButtons = [...panel.querySelectorAll('[data-phenomenon-step]')];
    const finderCache = new Map();
    let finderRequest;
    let finderTargets = [];
    let request;
    let loadedYear;
    let currentTime;
    let pendingFrame;
    let focusReturn;
    let annualAstronomy;
    let naturalRecords;
    let duplicateSourceIds = new Set();
    const mobileLayout = () => window.innerWidth < 968 || document.body.classList.contains('force-mobile');
    const quakePattern = /지진|땅이(?: 크게)? 흔들|地震|地動/u;
    let quakeAnimation;
    let stopWeatherEffect;
    const meteorImpactPattern = /운석|隕石|石隕|墜地|(?:유성|별)이.{0,12}땅에.{0,5}떨어/u;
    const impactPoint = 0.59;
    const weatherEffects = {
        snow: { duration: 2700, count: 108, dy: 116, size: 3.4 },
        hail: { duration: 1900, count: 74, dy: 650, size: 2.6 },
        locust: { duration: 3200, count: 158, size: 6.6 },
        flood: { duration: 3000, count: 88, dy: 550, size: 1.3 },
        storm: { duration: 3600, count: 264 },
        frost: { duration: 3650, count: 37 },
        drought: { duration: 3450, count: 22 },
        epidemic: { duration: 3700, count: 32 },
        meteor: { duration: 2650, count: 0 },
        comet: { duration: 2050, count: 0 },
        impact: { duration: 3000, count: 0 },
        eclipse: { duration: 3950, count: 0 }
    };

    function circle(paint, x, y, radius, color) {
        paint.fillStyle = color;
        paint.beginPath();
        paint.arc(x, y, radius, 0, 2 * Math.PI);
        paint.fill();
    }

    function drawFloodWater(paint, width, height, progress, seconds) {
        const rise = Math.min(1, progress / 0.76);
        const level = height * (1 - 0.27 * (1 - (1 - rise) ** 2));
        const water = paint.createLinearGradient(0, level, 0, height);
        water.addColorStop(0, 'rgba(82, 173, 183, 0.45)');
        water.addColorStop(0.13, 'rgba(29, 109, 134, 0.58)');
        water.addColorStop(1, 'rgba(11, 48, 71, 0.78)');
        paint.fillStyle = water;

        const surfaceY = x => level + 4 * Math.sin(x / 39 - seconds * 5) + 2 * Math.sin(x / 18 + seconds * 3);
        paint.beginPath();
        paint.moveTo(0, surfaceY(0));
        for (let x = 14; x < width; x += 14) paint.lineTo(x, surfaceY(x));
        paint.lineTo(width, surfaceY(width));
        paint.lineTo(width, height);
        paint.lineTo(0, height);
        paint.fill();

        for (const band of [0, 0.16, 0.39, 0.68]) {
            const depth = (height - level) * band;
            if (band && depth < 5) continue;
            paint.strokeStyle = band === 0 ? 'rgba(175, 226, 224, 0.74)' : 'rgba(160, 220, 219, 0.25)';
            paint.lineWidth = band === 0 ? 2 : 1;
            paint.beginPath();
            paint.moveTo(0, surfaceY(0) + depth);
            for (let x = 14; x < width + 14; x += 14) {
                paint.lineTo(x, surfaceY(x + band * 78) + depth);
            }
            paint.stroke();
        }
        return level;
    }

    function drawLocust(paint, x, y, size, phase, seconds, detail) {
        const wing = size * (0.22 + Math.abs(Math.sin(phase + seconds * 47)) * 0.89);
        paint.fillStyle = detail ? 'rgba(237, 211, 141, 0.78)' : 'rgba(193, 172, 109, 0.65)';
        paint.beginPath();
        paint.ellipse(x - size * 0.17, y - wing * 0.65, size * 1.06, wing * 0.29, -0.58, 0, 2 * Math.PI);
        paint.ellipse(x - size * 0.17, y + wing * 0.65, size * 1.06, wing * 0.29, 0.58, 0, 2 * Math.PI);
        paint.fill();
        paint.fillStyle = '#423022';
        paint.beginPath();
        paint.ellipse(x - size * 0.08, y, size, size * 0.24, -0.09, 0, 2 * Math.PI);
        paint.fill();
        if (!detail) return;

        circle(paint, x + size * 0.82, y - size * 0.12, size * 0.25, '#9e823d');
        paint.strokeStyle = 'rgba(93, 67, 37, 0.94)';
        paint.lineWidth = Math.max(0.7, size * 0.12);
        paint.beginPath();
        paint.moveTo(x + size * 0.24, y);
        paint.lineTo(x - size * 0.29, y + size * 0.50);
        paint.lineTo(x - size * 1.12, y + size * 0.37);
        paint.moveTo(x + size * 0.88, y - size * 0.14);
        paint.lineTo(x + size * 1.42, y - size * 0.57);
        paint.stroke();
    }

    function drawSnow(paint, x, y, size, detail) {
        circle(paint, x, y, size, detail ? '#eef8ff' : 'rgba(203, 226, 248, 0.72)');
        if (!detail) return;
        const arm = size * 1.35;
        paint.strokeStyle = 'rgba(235, 250, 255, 0.78)';
        paint.lineWidth = 0.8;
        paint.beginPath();
        for (let axis = 0; axis < 3; axis++) {
            const angle = axis * Math.PI / 3;
            const dx = arm * Math.cos(angle);
            const dy = arm * Math.sin(angle);
            paint.moveTo(x - dx, y - dy);
            paint.lineTo(x + dx, y + dy);
        }
        paint.stroke();
    }

    let cloudTexture;
    function getCloudTexture() {
        if (cloudTexture) return cloudTexture;
        const texture = document.createElement('canvas');
        texture.width = texture.height = 96;
        const paint = texture.getContext('2d');
        if (!paint) return null;
        for (const [x, y, size] of [[44,48,38], [61,41,30], [29,53,25], [51,59,26], [41,31,22]]) {
            const vapor = paint.createRadialGradient(x, y, size * 0.12, x, y, size);
            vapor.addColorStop(0, 'rgba(255, 255, 253, .33)');
            vapor.addColorStop(0.5, 'rgba(232, 239, 243, .20)');
            vapor.addColorStop(1, 'rgba(208, 226, 235, 0)');
            circle(paint, x, y, size, vapor);
        }
        cloudTexture = texture;
        return texture;
    }

    function drawTyphoon(paint, width, height, seconds, progress, particles) {
        const texture = getCloudTexture();
        if (!texture) return;
        const span = Math.min(width, height);
        const x = width * (0.69 - progress * 0.27);
        const y = height * (0.61 - progress * 0.20);
        const fade = paint.globalAlpha;
        const veil = paint.createRadialGradient(x, y, span * 0.07, x, y, span * 0.67);
        veil.addColorStop(0, 'rgba(103, 123, 147, 0)');
        veil.addColorStop(0.56, 'rgba(136, 158, 178, .18)');
        veil.addColorStop(1, 'rgba(146, 166, 187, 0)');
        circle(paint, x, y, span * 0.67, veil);

        // Spiral bands converge around an open eye while the whole storm drifts.
        particles.forEach((particle, index) => {
            const sweep = (Math.floor(index / 3) + particle.x * 0.8) / Math.ceil(particles.length / 3);
            const radius = span * (0.064 + 0.63 * sweep ** 1.18);
            const angle = index % 3 * (2 * Math.PI / 3) + sweep * 6.3 - seconds * 1.6 + particle.spread * 0.19;
            const size = span * (0.09 + 0.18 * sweep) * (0.72 + particle.y * 0.45);
            paint.globalAlpha = fade * (0.84 - sweep * 0.41);
            paint.drawImage(texture, x + radius * Math.cos(angle) - size / 2,
                y + radius * 0.82 * Math.sin(angle) - size / 2, size, size);
        });
        // Pack smaller clouds tightly around the eye and keep its center clear.
        const eyewall = span * 0.057;
        for (let index = 0; index < 42; index++) {
            const angle = index * 2 * Math.PI / 42 - seconds * 2.35;
            const size = span * (0.068 + 0.020 * Math.sin(index * 2.7));
            const radius = eyewall * (1 + 0.11 * Math.cos(index * 1.9));
            paint.globalAlpha = fade * 0.91;
            paint.drawImage(texture, x + radius * Math.cos(angle) - size / 2,
                y + radius * 0.83 * Math.sin(angle) - size / 2, size, size);
        }
        const eye = paint.createRadialGradient(x, y, 0, x, y, eyewall * 0.58);
        eye.addColorStop(0, '#000');
        eye.addColorStop(0.65, '#000');
        eye.addColorStop(1, 'transparent');
        paint.globalAlpha = 1;
        paint.globalCompositeOperation = 'destination-out';
        circle(paint, x, y, eyewall * 0.58, eye);
        paint.globalCompositeOperation = 'source-over';
        paint.globalAlpha = fade;
    }

    function drawFrost(paint, width, height, progress, particles) {
        const span = Math.min(width, height);
        const glaze = paint.createRadialGradient(width / 2, height / 2, span * 0.13, width / 2, height / 2, Math.hypot(width, height) * 0.52);
        glaze.addColorStop(0, 'rgba(138, 206, 249, 0)');
        glaze.addColorStop(1, `rgba(181, 224, 250, ${Math.min(.38, progress * .64)})`);
        paint.fillStyle = glaze;
        paint.fillRect(0, 0, width, height);
        const fade = paint.globalAlpha;
        particles.forEach((particle, index) => {
            const growth = Math.min(1, Math.max(0, (progress - particle.y * 0.46) * 2.4));
            if (!growth) return;
            const side = index % 4;
            const inset = 0.03 + particle.spread ** 2 * 0.22;
            const x = side < 2 ? width * (side ? 1 - inset : inset) : width * particle.x;
            const y = side < 2 ? height * particle.x : height * (side === 3 ? 1 - inset : inset);
            const radius = span * (0.045 + particle.x * 0.072) * growth;
            paint.globalAlpha = fade * (0.55 + 0.35 * particle.y);
            paint.lineWidth = Math.max(0.8, radius * 0.032);
            paint.strokeStyle = 'rgba(203, 239, 255, 0.93)';
            paint.beginPath();
            for (let arm = 0; arm < 6; arm++) {
                const direction = particle.phase + arm * Math.PI / 3;
                const dx = Math.cos(direction);
                const dy = Math.sin(direction);
                paint.moveTo(x, y);
                paint.lineTo(x + dx * radius, y + dy * radius);
                for (const pair of [0.38, 0.64, 0.83]) {
                    const tx = x + dx * radius * pair;
                    const ty = y + dy * radius * pair;
                    const twig = radius * (0.32 - pair * 0.20);
                    paint.moveTo(tx + Math.cos(direction - 0.8) * twig, ty + Math.sin(direction - 0.8) * twig);
                    paint.lineTo(tx, ty);
                    paint.lineTo(tx + Math.cos(direction + 0.8) * twig, ty + Math.sin(direction + 0.8) * twig);
                }
            }
            paint.stroke();
        });
        paint.globalAlpha = fade;
    }

    function drawDrought(paint, width, height, progress, particles) {
        const span = Math.min(width, height);
        const x = width * 0.50;
        const y = height * 0.21;
        const warmth = paint.createRadialGradient(x, y, 0, x, y, Math.max(width, height) * 0.63);
        warmth.addColorStop(0, 'rgba(255, 201, 98, .65)');
        warmth.addColorStop(0.40, 'rgba(223, 115, 36, .29)');
        warmth.addColorStop(1, 'rgba(116, 49, 24, 0)');
        paint.fillStyle = warmth;
        paint.fillRect(0, 0, width, height);
        circle(paint, x, y, span * 0.046, '#fff0b5');

        const groundY = height * 0.70;
        const fade = paint.globalAlpha;
        particles.forEach((particle, index) => {
            const growth = Math.min(1, Math.max(0, (progress - 0.22 - particle.y * 0.31) * 2.8));
            if (!growth) return;
            const heading = particle.phase;
            const length = span * (0.05 + 0.29 * particle.x) * growth;
            const startX = x + particle.spread * span * 0.29;
            const startY = groundY + (particle.y - 0.5) * span * 0.19;
            paint.globalAlpha = fade * (0.56 + growth * 0.32);
            paint.beginPath();
            paint.moveTo(startX, startY);
            for (let segment = 1; segment <= 5; segment++) {
                const distance = length * segment / 5;
                const bend = Math.sin(index + segment * 2.7) * distance * 0.16;
                const endX = startX + Math.cos(heading) * distance + Math.sin(heading) * bend;
                const endY = startY + Math.sin(heading) * distance * 0.53 + bend * 0.48;
                paint.lineTo(endX, endY);
                if (segment === 3) {
                    const branch = length * 0.24;
                    paint.lineTo(endX + Math.cos(heading + 0.79) * branch,
                        endY + Math.sin(heading + 0.79) * branch * 0.57);
                    paint.moveTo(endX, endY);
                }
            }
            paint.lineWidth = 2.8;
            paint.strokeStyle = 'rgba(255, 200, 122, .55)';
            paint.stroke();
            paint.lineWidth = Math.max(0.9, 1.8 * growth);
            paint.strokeStyle = '#39251c';
            paint.stroke();
        });
        paint.globalAlpha = fade;
    }

    function drawEpidemic(paint, width, height, progress, particles) {
        const span = Math.min(width, height);
        const centerX = width * 0.49;
        const centerY = height * 0.47;
        const fade = paint.globalAlpha;
        particles.forEach((particle, index) => {
            const wave = Math.floor(index / 8);
            const age = (progress - wave * 0.14) / 0.60;
            if (age <= 0) return;
            const spread = 1 - (1 - Math.min(1, age)) ** 2;
            const angle = particle.phase;
            const distance = span * (0.08 + wave * 0.12 + particle.y * 0.12) * spread;
            const x = centerX + Math.cos(angle) * distance * Math.min(1.6, width / height);
            const y = centerY + Math.sin(angle) * distance * 0.78;
            const size = span * (0.018 + particle.x * 0.016) * Math.min(1, age * 4);
            paint.globalAlpha = fade * Math.min(1, age * 3);
            paint.strokeStyle = 'rgba(232, 104, 119, .26)';
            paint.lineWidth = 1;
            paint.beginPath();
            paint.moveTo(centerX + (x - centerX) * 0.53, centerY + (y - centerY) * 0.53);
            paint.lineTo(x, y);
            paint.stroke();
            const membrane = paint.createRadialGradient(x - size * 0.3, y - size * 0.3, 0, x, y, size);
            membrane.addColorStop(0, '#ef9a9d');
            membrane.addColorStop(0.55, '#a44d68');
            membrane.addColorStop(1, '#51253f');
            circle(paint, x, y, size, membrane);
            paint.strokeStyle = '#c77386';
            paint.lineWidth = Math.max(1, size * 0.12);
            for (let spoke = 0; spoke < 9; spoke++) {
                const heading = angle + spoke * Math.PI * 2 / 9 + progress * 0.7;
                const dx = Math.cos(heading) * size;
                const dy = Math.sin(heading) * size;
                paint.beginPath();
                paint.moveTo(x + dx * 0.89, y + dy * 0.89);
                paint.lineTo(x + dx * 1.29, y + dy * 1.29);
                paint.stroke();
                circle(paint, x + dx * 1.29, y + dy * 1.29, size * 0.14, '#e18f9c');
            }
        });
        paint.globalAlpha = fade;
    }

    function drawImpact(paint, width, height, progress) {
        const x = width * 0.50;
        const y = height * 0.63;
        const span = Math.min(width, height);
        const radius = span * (0.025 + progress * 0.29);
        const fade = (1 - progress) ** 2;
        const glow = paint.createRadialGradient(x, y, 0, x, y, radius * 1.5);
        glow.addColorStop(0, `rgba(255, 217, 158, ${fade * .72})`);
        glow.addColorStop(0.30, `rgba(220, 113, 56, ${fade * .54})`);
        glow.addColorStop(1, 'rgba(111, 75, 53, 0)');
        circle(paint, x, y, radius * 1.5, glow);
        paint.strokeStyle = `rgba(243, 191, 137, ${fade * 0.76})`;
        paint.lineWidth = Math.max(1, 3 - 2 * progress);
        paint.beginPath();
        paint.ellipse(x, y, radius, radius * 0.35, 0, 0, Math.PI * 2);
        paint.stroke();
        for (let index = 0; index < 24; index++) {
            const angle = index * 2.39996;
            const distance = radius * (0.65 + 0.55 * Math.abs(Math.sin(index * 4.1)));
            const dx = Math.cos(angle) * distance;
            const dy = Math.sin(angle) * distance * 0.42 - span * 0.08 * Math.sin(Math.PI * progress);
            circle(paint, x + dx, y + dy, 1 + (index % 3) * fade, `rgba(251, 165, 102, ${fade * 0.83})`);
        }
    }

    const meteorTracks = [
        { delay: 0.16, flight: 0.91, from: [0.64, 0.02], to: [0.27, 0.41], depth: 0.47 },
        { delay: 0.47, flight: 0.78, from: [0.94, 0.08], to: [0.53, 0.57], depth: 0.78 },
        { delay: 0.80, flight: 0.71, from: [0.70, -0.08], to: [0.19, 0.51], depth: 1.15 },
        { delay: 1.18, flight: 0.64, from: [0.98, 0.24], to: [0.56, 0.73], depth: 1.56 }
    ];
    const cometTrack = { delay: 0.13, flight: 1.52, from: [0.85, -0.08], to: [0.50, 0.48], depth: 0.92 };

    function drawMeteorStreak(paint, width, height, seconds, track) {
        const progress = (seconds - track.delay) / track.flight;
        if (progress <= 0 || progress >= 1) return;

        const dx = (track.to[0] - track.from[0]) * width;
        const dy = (track.to[1] - track.from[1]) * height;
        const distance = Math.hypot(dx, dy);
        const span = Math.min(width, height);
        const headX = track.from[0] * width + dx * progress;
        const headY = track.from[1] * height + dy * progress;
        // Backtrack along the same trajectory so the tail never points sideways.
        const tailLength = Math.min(distance * progress, span * (0.09 + track.depth * 0.11));
        const tailX = headX - dx / distance * tailLength;
        const tailY = headY - dy / distance * tailLength;
        const visibility = Math.min(1, progress * 9, (1 - progress) * 5);
        const trail = paint.createLinearGradient(tailX, tailY, headX, headY);
        trail.addColorStop(0, 'rgba(183, 212, 252, 0)');
        trail.addColorStop(0.65, `rgba(195, 225, 255, ${visibility * 0.50})`);
        trail.addColorStop(1, `rgba(255, 248, 221, ${visibility})`);
        paint.strokeStyle = trail;
        paint.lineCap = 'round';
        paint.lineWidth = Math.max(0.75, span * 0.006 * track.depth);
        paint.beginPath();
        paint.moveTo(tailX, tailY);
        paint.lineTo(headX, headY);
        paint.stroke();
    }

    function drawMeteorShower(paint, width, height, seconds) {
        const dusk = paint.createLinearGradient(0, 0, 0, height * 0.72);
        dusk.addColorStop(0, 'rgba(6, 13, 34, 0.36)');
        dusk.addColorStop(0.44, 'rgba(6, 13, 34, 0.21)');
        dusk.addColorStop(1, 'rgba(6, 13, 34, 0)');
        paint.fillStyle = dusk;
        paint.fillRect(0, 0, width, height * 0.72);
        for (const track of meteorTracks) drawMeteorStreak(paint, width, height, seconds, track);
    }

    function drawFallingMeteorite(paint, width, height, progress) {
        const flight = Math.min(1, progress / impactPoint);
        const distance = flight * (0.58 + 0.42 * flight);
        const x = width * (0.85 - 0.35 * distance);
        const y = height * (-0.09 + 0.72 * distance);
        const dx = -0.35 * width;
        const dy = 0.72 * height;
        const length = Math.hypot(dx, dy);
        const tail = Math.min(width, height) * (0.28 + 0.10 * distance);
        const offsetX = -tail * dx / length;
        const offsetY = -tail * dy / length;
        const tailX = x + offsetX;
        const tailY = y + offsetY;
        const trail = paint.createLinearGradient(tailX, tailY, x, y);
        trail.addColorStop(0, 'rgba(140, 172, 255, 0)');
        trail.addColorStop(0.47, 'rgba(118, 173, 244, 0.42)');
        trail.addColorStop(0.83, '#f5945f');
        trail.addColorStop(1, '#fff3cc');
        paint.fillStyle = trail;
        paint.beginPath();
        paint.moveTo(tailX, tailY);
        paint.quadraticCurveTo(x + offsetX * 0.45 - offsetY * 0.09, y + offsetY * 0.45 + offsetX * 0.09, x, y);
        paint.quadraticCurveTo(x + offsetX * 0.47 + offsetY * 0.10, y + offsetY * 0.47 - offsetX * 0.10, tailX, tailY);
        paint.fill();

        paint.strokeStyle = trail;
        paint.lineWidth = Math.max(1.5, tail * 0.027);
        paint.lineCap = 'round';
        paint.beginPath();
        paint.moveTo(x + offsetX * 0.65, y + offsetY * 0.65);
        paint.lineTo(x, y);
        paint.stroke();

        for (let index = 1; index <= 12; index++) {
            const trailOffset = (index / 13 + progress * 2.7) % 1;
            const spread = Math.sin(index * 2.4) * tail * 0.12 * trailOffset;
            circle(paint, x + offsetX * trailOffset + spread, y + offsetY * trailOffset,
                Math.max(0.65, tail * 0.018 * (1 - trailOffset)), 'rgba(255, 201, 145, 0.72)');
        }
        const glow = paint.createRadialGradient(x, y, 0, x, y, tail * 0.27);
        glow.addColorStop(0, 'rgba(255, 240, 188, 0.9)');
        glow.addColorStop(0.28, 'rgba(255, 170, 84, 0.52)');
        glow.addColorStop(1, 'rgba(255, 128, 56, 0)');
        circle(paint, x, y, tail * 0.27, glow);
        circle(paint, x, y, Math.max(2.5, tail * 0.036), '#fffae3');
    }

    function drawEclipse(paint, width, height, progress) {
        const diameter = Math.hypot(width, height) * 0.82;
        const radius = diameter / 2;
        const x = -radius + (width + diameter) * progress;
        const y = height * 0.48;
        const darkness = 0.99 * Math.sin(Math.PI * progress) ** 0.55;
        // A concentrated umbra and a narrow penumbra make the round edge visible.
        const shadow = paint.createRadialGradient(x, y, radius * 0.54, x, y, radius);
        shadow.addColorStop(0, `rgba(1, 3, 10, ${darkness})`);
        shadow.addColorStop(0.52, `rgba(2, 4, 12, ${darkness * 0.96})`);
        shadow.addColorStop(0.75, `rgba(4, 7, 16, ${darkness * 0.68})`);
        shadow.addColorStop(1, 'rgba(7, 13, 25, 0)');
        circle(paint, x, y, radius, shadow);
    }

    function playWeatherEffect(kind, allowVibration) {
        const effect = weatherEffects[kind];
        const globe = Boolean(window._is3dMode);
        const mapSurface = globe ? window.mlMap3d?.getContainer() : document.getElementById('map');
        if (!mapSurface) return;
        const width = mapSurface.clientWidth;
        const height = mapSurface.clientHeight;
        if (!width || !height) return;

        const canvas = document.createElement('canvas');
        const paint = canvas.getContext('2d');
        if (!paint) return;
        canvas.className = 'year-detail-weather-effect';
        canvas.dataset.phenomenon = kind;
        canvas.setAttribute('aria-hidden', 'true');
        canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:${globe ? 2 : 610}`;
        const lite = window._mapPerformanceMode === 'lite';
        const ratio = Math.min(window.devicePixelRatio || 1, lite ? 1 : 1.5);
        canvas.width = Math.ceil(width * ratio);
        canvas.height = Math.ceil(height * ratio);
        paint.scale(ratio, ratio);
        mapSurface.appendChild(canvas);

        const localCount = kind === 'locust' ? (lite ? 96 : 158)
            : kind === 'storm' ? (lite ? 156 : 264)
                : Math.max(32, Math.ceil(width * height / 9400));
        const particles = Array.from({ length: Math.min(effect.count, localCount) }, () => ({
            x: Math.random(),
            y: Math.random(),
            spread: Math.random() + Math.random() - 1,
            speed: 0.55 + Math.random() * 0.8,
            size: (effect.size || 0) * (0.37 + Math.random() * 0.87),
            phase: Math.random() * 2 * Math.PI
        }));
        const wrap = (position, span) => ((position % span) + span) % span;
        const started = performance.now();
        let frame;
        let lastDraw = -Infinity;
        let impacted = false;
        stopWeatherEffect = () => {
            cancelAnimationFrame(frame);
            canvas.remove();
            stopWeatherEffect = null;
        };

        const draw = now => {
            const elapsed = now - started;
            if (elapsed >= effect.duration || !canvas.isConnected || Boolean(window._is3dMode) !== globe) {
                stopWeatherEffect();
                return;
            }
            frame = requestAnimationFrame(draw);
            if (lite && now - lastDraw < 32) return;
            lastDraw = now;
            const seconds = elapsed / 1000;
            const progress = elapsed / effect.duration;
            paint.clearRect(0, 0, width, height);
            paint.globalAlpha = Math.min(1, elapsed / 140, (effect.duration - elapsed) / 500);
            if (kind === 'eclipse') {
                drawEclipse(paint, width, height, progress);
                return;
            }
            if (kind === 'meteor') {
                drawMeteorShower(paint, width, height, seconds);
                return;
            }
            if (kind === 'comet') {
                drawMeteorStreak(paint, width, height, seconds, cometTrack);
                return;
            }
            if (kind === 'impact') {
                if (progress >= impactPoint) {
                    if (!impacted) {
                        impacted = true;
                        shakeEarthquakeMap();
                        if (allowVibration) navigator.vibrate([65, 35, 32]);
                    }
                    drawImpact(paint, width, height, (progress - impactPoint) / (1 - impactPoint));
                } else drawFallingMeteorite(paint, width, height, progress);
                return;
            }
            if (kind === 'storm') {
                drawTyphoon(paint, width, height, seconds, progress, particles);
                return;
            }
            if (kind === 'epidemic') {
                drawEpidemic(paint, width, height, progress, particles);
                return;
            }
            if (kind === 'frost') {
                drawFrost(paint, width, height, progress, particles);
                return;
            }
            if (kind === 'drought') {
                drawDrought(paint, width, height, progress, particles);
                return;
            }
            paint.lineCap = 'round';
            const floodLevel = kind === 'flood' ? drawFloodWater(paint, width, height, progress, seconds) : height;
            for (const particle of particles) {
                const distance = seconds * particle.speed;
                const flutter = Math.sin(particle.phase + seconds * 9);
                const size = particle.size;
                const near = size > effect.size;
                if (kind === 'locust') {
                    const group = Math.min(3, Math.floor(particle.y * 4));
                    const localY = particle.y * 4 - group;
                    const x = wrap(width * (particle.x * 0.84 + progress * (0.42 + group * 0.07))
                        + flutter * 12, width + 32) - 16;
                    const y = height * (0.13 + group * 0.24 + (localY - 0.5) * 0.19)
                        + flutter * 10 + Math.sin(progress * 4 + group) * height * 0.045;
                    drawLocust(paint, x, y, size, particle.phase, seconds, near);
                    continue;
                }
                const isFlood = kind === 'flood';
                const floor = isFlood ? floodLevel : height;
                const y = wrap(particle.y * height + distance * effect.dy, floor + 40) - 20;
                const x = isFlood
                    ? wrap(particle.x * width + distance * 64, width + 28) - 14
                    : width * (0.5 + particle.spread * (near ? 0.26 : 0.34))
                        + (y - height / 2) * 0.10 + flutter * (near ? 12 : 7);
                if (kind === 'snow') {
                    drawSnow(paint, x, y, size, near);
                    continue;
                }

                paint.strokeStyle = isFlood ? 'rgba(163, 220, 255, 0.66)' : 'rgba(177, 222, 252, 0.78)';
                paint.lineWidth = size * 0.72;
                paint.beginPath();
                paint.moveTo(x - (isFlood ? 8 : 4), y - size * (isFlood ? 19 : 7));
                paint.lineTo(x, y);
                paint.stroke();
                if (!isFlood) {
                    circle(paint, x, y, size, '#d1e9f7');
                    circle(paint, x - size * 0.2, y - size * 0.26, size * 0.44, '#f9fdff');
                }
                if (isFlood && y > floor - 24) {
                    const ripple = Math.max(1, (y - floor + 24) * 0.5);
                    paint.strokeStyle = 'rgba(182, 234, 240, 0.55)';
                    paint.lineWidth = 0.8;
                    paint.beginPath();
                    paint.ellipse(x, floor + 3, ripple, ripple * 0.29, 0, 0, 2 * Math.PI);
                    paint.stroke();
                }
            }
        };
        frame = requestAnimationFrame(draw);
    }

    function shakeEarthquakeMap() {
        const surface = window._is3dMode
            ? window.mlMap3d?.getCanvasContainer()
            : document.querySelector('#map .leaflet-map-pane');
        if (!surface?.animate) return;
        quakeAnimation?.cancel();
        quakeAnimation = surface.animate([
            { translate: '0 0' },
            { translate: '-12px 4px' },
            { translate: '12px -5px' },
            { translate: '-10px -3px' },
            { translate: '9px 4px' },
            { translate: '-7px 2px' },
            { translate: '5px -2px' },
            { translate: '-3px -1px' },
            { translate: '1px 1px' },
            { translate: '0 0' }
        ], { duration: 620, easing: 'ease-out' });
    }

    function recordClick(action, kind, text = '') {
        if (kind === 'meteor') {
            if (meteorImpactPattern.test(text)) kind = 'impact';
            else if (/혜성|彗星/u.test(text)) kind = 'comet';
        }
        if (kind !== 'quake' && !Object.hasOwn(weatherEffects, kind)) return action;
        return event => {
            const effectsEnabled = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
            const allowVibration = effectsEnabled && event.isTrusted && navigator.maxTouchPoints > 0
                && typeof navigator.vibrate === 'function';
            if (kind === 'quake' && allowVibration) {
                navigator.vibrate([35, 35, 25]);
            }
            action?.();
            stopWeatherEffect?.();
            if (!effectsEnabled) return;
            if (kind === 'quake') shakeEarthquakeMap();
            else playWeatherEffect(kind, allowVibration);
        };
    }

    function node(tag, text, className) {
        const element = document.createElement(tag);
        if (text) element.textContent = text;
        if (className) element.className = className;
        return element;
    }

    function item(name, meta, action, excerpt) {
        const row = node(action ? 'button' : 'div', '', 'year-detail-item');
        if (action) {
            row.type = 'button';
            row.addEventListener('click', action);
        }
        row.append(node('strong', name));
        if (meta) row.append(node('small', meta));
        if (excerpt) row.append(node('span', excerpt, 'year-detail-excerpt'));
        return row;
    }

    function renderList(container, items, emptyLabel, limit) {
        container.replaceChildren(...items.slice(0, limit));
        if (!items.length) container.append(node('p', emptyLabel, 'year-detail-empty'));
        if (items.length > limit) {
            const extra = node('details', '', 'year-detail-more');
            extra.append(node('summary', `나머지 ${items.length - limit}건 보기`), ...items.slice(limit));
            container.append(extra);
        }
    }

    function close() {
        panel.hidden = true;
        toggle.setAttribute('aria-expanded', 'false');
        window.releaseAppPanel?.(panel);
        request?.abort();
        finderRequest?.abort();
        loadedYear = undefined;
        currentTime = undefined;
        focusReturn?.focus();
    }

    function open(trigger) {
        focusReturn = trigger;
        panel.hidden = false;
        toggle.setAttribute('aria-expanded', 'true');
        window.bringAppPanelToFront?.(panel, { keepTimeControls:false });
        refresh();
        if (trigger) panel.querySelector('.year-detail-close').focus();
        updateFinder();
    }

    function openSideDetail(action) {
        if (mobileLayout()) close();
        action();
    }

    function refresh() {
        if (panel.hidden || !window.mapYearDetailData) return;
        cancelAnimationFrame(pendingFrame);
        pendingFrame = requestAnimationFrame(render);
    }

    function render() {
        if (panel.hidden) return;
        const mapData = window.mapYearDetailData;
        const time = mapData.readTime();
        if (!Number.isFinite(time.year)) return;
        const yearChanged = loadedYear !== time.year;
        const yearText = time.year < 0 ? `기원전 ${Math.abs(time.year)}년` : `서기 ${time.year}년`;
        yearLabel.textContent = `${yearText} · ${time.month}월`;
        title.textContent = `${yearText} 상세 기록`;
        for (const button of steps) button.disabled = !mapData.canStep(Number(button.dataset.yearStep));

        if (!currentTime || currentTime.year !== time.year || currentTime.month !== time.month || !countries.children.length) {
            const active = mapData.countries(time.year, time.month);
            const rows = active.map(country => {
                const action = country.id ? () => openSideDetail(() => mapData.openCountry(country.id)) : null;
                const row = item(country.name, country.context, action);
                if (country.color) row.style.setProperty('--country-color', country.color);
                return row;
            });
            renderList(countries, rows, '이 연월에 표시할 국가 기록이 없습니다.', 6);
        }
        const monthChanged = currentTime?.month !== time.month;
        currentTime = time;
        if (yearChanged) loadYear(time.year, mapData);
        else if (monthChanged && annualAstronomy) renderAstronomy();
        if (yearChanged || monthChanged) updateFinder();

    }

    async function readJson(path, signal) {
        const response = await fetch(path, { signal, cache:'no-store' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json();
    }

    function monthOf(record) {
        const month = Number(record.month);
        return month >= 1 && month <= 12 ? month : null;
    }

    function cleanText(value) {
        return String(value || '').trim();
    }

    function shorten(text, length) {
        return text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;
    }

    function renderNews(year, mapData, results) {
        const origins = ['등록 사건', '연구 기록', '원전 사료'];
        const records = [];
        const seen = new Set();
        const expanded = news.querySelector('.year-detail-more')?.open;
        const activeElement = document.activeElement;
        const focusedRecord = news.contains(activeElement) ? activeElement.dataset.newsKey : null;
        const focusedSummary = news.contains(activeElement) && activeElement.tagName === 'SUMMARY';

        for (const [index, result] of results.entries()) {
            if (result.status !== 'fulfilled' || !Array.isArray(result.value)) continue;
            const sorted = [...result.value].sort((a, b) => (monthOf(a) || 13) - (monthOf(b) || 13));
            for (const record of sorted) {
                const text = cleanText(record.text || record.content || record.records?.korean?.content || record.original_content || record.description);
                const name = cleanText(record.title || record.event_name || record.name) || shorten(text, 72);
                if (!name) continue;
                const month = monthOf(record);
                const key = `${month}|${name.replace(/\s+/g, '')}`;
                if (seen.has(key)) continue;
                seen.add(key);
                const origin = [month ? '' : '월 미상', origins[index], record.source_name || record.source || record.records?.korean?.source || record.records?.chinese?.source].filter(Boolean).join(' · ');
                const action = index === 0 && (month || (record.lat != null && record.lng != null))
                    ? () => { mapData.openEvent(year, month, record); }
                    : index > 0 && record._id
                        ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({ id:record._id, type:index === 1 ? 'history' : 'source', year, month, title:name }))
                        : null;
                const heading = month ? `${month}월 · ${name}` : name;
                const kind = /일식|日[食蝕]/u.test(name) ? 'eclipse' : findNaturalPhenomenon(name, text)?.[0];
                const row = item(heading, origin, recordClick(action, kind, name + ' ' + text), text && text !== name ? shorten(text, 128) : '');
                row.dataset.newsKey = key;
                records.push(row);
                if (records.length === 18) break;
            }
            if (records.length === 18) break;
        }

        const pending = results.some(result => result.status === 'pending');
        const failed = results.some(result => result.status === 'rejected');
        const emptyLabel = pending ? '불러오는 중…' : failed
            ? '일부 기록을 불러오지 못했습니다.' : '등록된 사건이나 날짜가 있는 기록이 없습니다.';
        renderList(news, records, emptyLabel, 2);
        const more = news.querySelector('.year-detail-more');
        if (more && expanded) more.open = true;
        if (focusedSummary) more?.querySelector('summary')?.focus({ preventScroll: true });
        if (focusedRecord) {
            const next = records.find(row => row.dataset.newsKey === focusedRecord && row.tagName === 'BUTTON');
            if (next?.closest('details')) more.open = true;
            next?.focus({ preventScroll: true });
        }
        if (records.length && (pending || failed)) {
            news.append(node('p', pending ? '다른 출처를 불러오는 중…' : '일부 출처는 불러오지 못했습니다.', 'year-detail-empty'));
        }
    }

    const naturalPhenomena = [
        ['quake', '지진', quakePattern, ['지진','땅이 크게 흔들','地震','地動']],
        ['flood', '홍수', window.historyPhenomena.flood],
        ['locust', '메뚜기 피해', /메뚜기|황충|蝗災|[大飛]蝗|蝗食/u, ['메뚜기','황충','蝗災','大蝗','飛蝗','蝗食']],
        ['frost', '서리', /서리가.{0,12}내|서리 피해|늦서리|이른 서리|降霜|隕霜|霜殺|早霜/u, ['서리가 내','서리가 많이','서리 피해','늦서리','이른 서리','降霜','隕霜','霜殺','早霜']],
        ['drought', '가뭄', /가뭄|旱災|大旱|久旱/u, ['가뭄','旱災','大旱','久旱']],
        ['hail', '우박', /우박|雨雹|雹災/u, ['우박','雨雹','雹災']],
        ['storm', '태풍·폭풍', /태풍|폭풍|暴風|大風/u, ['태풍','폭풍','暴風','大風']],
        ['snow', '폭설·한파', /폭설|이상 한파|눈이.{0,8}(?:내리|내렸|쏟아)|大雪|降雪/u, ['폭설','이상 한파','눈이 내','大雪','降雪']],
        ['epidemic', '역병', /역병|전염병|돌림병|疫病|大疫|疫死|疾疫/u, ['역병','전염병','돌림병','疫病','大疫','疫死','疾疫']],
        ['meteor', '유성·혜성', /유성우|유성이\s*(?:떨어|나타|보이|보였|지나)|별이 떨어|혜성|彗星|流星|星隕|운석|隕石|石隕/u, ['유성우','유성이 떨어','유성이 나타','별이 떨어','혜성','彗星','流星','星隕','운석','隕石','石隕']]
    ];
    function findNaturalPhenomenon(title, text) {
        return naturalPhenomena.find(([, , pattern]) => pattern.test(title))
            || naturalPhenomena.find(([, , pattern]) => pattern.test(text));
    }
    for (const [kind, label] of naturalPhenomena) filter.add(new Option(label, kind));
    // Row-major indices in the four-column medallion atlas.
    const medallionCells = {
        eclipse:0, total:1, partial:2, annular:3,
        meteor:4, quake:5, flood:6, drought:7,
        frost:8, locust:9, storm:10, hail:11,
        epidemic:12, snow:13, hybrid:14
    };

    function addPhenomenonIcon(card, kind, icon = kind) {
        card.dataset.phenomenon = kind;
        const cell = medallionCells[icon];
        if (cell === undefined) return;
        const badge = node('span', '', 'year-detail-phenomenon-icon');
        badge.setAttribute('aria-hidden', 'true');
        badge.dataset.medallion = icon;
        badge.style.setProperty('--medallion-x', `${(cell % 4) * 100 / 3}%`);
        badge.style.setProperty('--medallion-y', `${Math.floor(cell / 4) * 100 / 3}%`);
        card.append(badge);
    }

    function eclipseMedallion(event) {
        const typeCode = String(event.type_code || '').trim().toUpperCase()[0];
        return { T:'total', P:'partial', A:'annular', H:'hybrid' }[typeCode]
            || ({ '개기일식':'total', '부분일식':'partial', '금환일식':'annular', '혼성일식':'hybrid' })[event.type]
            || 'eclipse';
    }

    function findNaturalRecords(results) {
        const seen = new Set();
        return results.flatMap((result, index) => {
            if (result.status !== 'fulfilled' || !Array.isArray(result.value)) return [];
            return result.value.flatMap(record => {
                const title = cleanText(record.title || record.event_name || record.name);
                const text = cleanText(record.text || record.content || record.records?.korean?.content || record.records?.chinese?.content);
                const category = findNaturalPhenomenon(title, text);
                if (!category) return [];
                const name = title || shorten(text, 64);
                const month = monthOf(record);
                const key = `${month}|${name.replace(/\s+/g, '')}`;
                if (seen.has(key)) return [];
                seen.add(key);
                return [{ record, index, name, text, month, kind:category[0], category:category[1] }];
            });
        }).sort((a, b) => (a.month || 13) - (b.month || 13));
    }

    function renderAstronomy() {
        const { year, month } = currentTime;
        const data = annualAstronomy;
        const date = value => value == null ? '–' : String(value).padStart(2, '0');
        const coordinate = (value, positive, negative) => {
            if (value == null || value === '' || !Number.isFinite(Number(value))) return '';
            return `${Math.abs(Number(value)).toFixed(2)}° ${Number(value) < 0 ? negative : positive}`;
        };
        const calculations = data.events || [];
        const confirmedMonth = event => event.calendar_alignment === 'sexagenary_day_exact'
            ? Number(event.timeline_month) : null;
        const toCard = event => {
            const julianDate = `${event.julian_year ?? event.year}-${date(event.julian_month ?? event.month)}-${date(event.julian_day ?? event.day)}`;
            const lat = coordinate(event.greatest?.lat, 'N', 'S');
            const lng = coordinate(event.greatest?.lng, 'E', 'W');
            const action = lat && lng ? () => {
                if (mobileLayout()) close();
                if (!window.eclipseLayer?.focusEvent(event)) {
                    window.mapYearDetailData.openEvent(year, null, event.greatest);
                }
            } : null;
            const maximum = lat && lng ? `최대식 지점 ${lat}, ${lng}` : '';
            const magnitude = event.magnitude != null ? `식분 ${event.magnitude}` : '';
            const saros = event.saros != null ? `사로스 ${event.saros}` : '';
            const meta = `NASA 계산 · 율리우스력 ${julianDate} · ${confirmedMonth(event) ? `음력 ${confirmedMonth(event)}월` : '음력 월 미확정'}`;
            const card = item(event.type || '일식', meta, recordClick(action, 'eclipse'), [maximum, magnitude, saros].filter(Boolean).join(' · '));
            addPhenomenonIcon(card, 'eclipse', eclipseMedallion(event));
            card.prepend(node('span', action ? '일식 · 최대식 지점 보기' : '일식', 'year-detail-event-type'));
            return card;
        };
        const entries = (filter.value === 'all' || filter.value === 'eclipse' ? calculations : []).map(event => ({
            month:confirmedMonth(event), kind:'eclipse', card:toCard(event)
        }));
        const seenRecords = new Set();
        for (const { record, index, name, text, month:recordMonth, category, kind } of naturalRecords || []) {
            if (filter.value !== 'all' && filter.value !== kind) continue;
            const source = record.source || record.records?.korean?.source || ['등록 사건', '연구 기록', '원전 사료'][index];
            const meta = [recordMonth ? `${recordMonth}월` : '월 미상', source].join(' · ');
            const action = index > 0 && record._id ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({
                id:record._id, type:index === 1 ? 'history' : 'source', year, month:recordMonth, title:name
            })) : index === 0 && recordMonth ? () => window.mapYearDetailData.openEvent(year, recordMonth, record) : null;
            const card = item(name, meta, recordClick(action, kind, name + ' ' + text), name === text ? '' : shorten(text, 128));
            card.prepend(node('span', category, 'year-detail-event-type'));
            addPhenomenonIcon(card, kind);
            entries.push({ month:recordMonth, kind, card });
            seenRecords.add(String(record._id || name));
        }
        const searchHits = finderCache.get(filter.value)?.byYear.get(year) || [];
        for (const hit of searchHits) {
            if (seenRecords.has(hit.key) || duplicateSourceIds.has(hit.key)) continue;
            const action = hit.record.type ? () => openSideDetail(() => window.openLinkedHistoryRecord?.({
                id:hit.record._id, type:hit.record.type, year, month:hit.month, title:hit.title
            })) : () => window.mapYearDetailData.openEvent(year, hit.month, hit.record);
            const card = item(hit.title, [hit.month ? `${hit.month}월` : '월 미상', hit.record.source || (hit.record.type === 'source' ? '원전 사료' : '등록 기록')].join(' · '), recordClick(action, filter.value, hit.title));
            card.prepend(node('span', filter.selectedOptions[0].textContent, 'year-detail-event-type'));
            addPhenomenonIcon(card, filter.value);
            entries.push({ month:hit.month, kind:filter.value, card });
            seenRecords.add(hit.key);
        }

        entries.sort((a, b) => Number(b.month === month) - Number(a.month === month)
            || (a.month || 13) - (b.month || 13));
        // Keep an eclipse and a natural event visible when the year has both.
        const first = entries[0];
        const second = first && (entries.find(entry => (entry.kind === 'eclipse') !== (first.kind === 'eclipse')) || entries[1]);
        const featured = [first, second].filter(Boolean);
        const remaining = entries.filter(entry => !featured.includes(entry));
        const expanded = astronomy.querySelector('.year-detail-more')?.open;
        astronomy.replaceChildren();
        if (featured.length) {
            const list = node('div', '', 'year-detail-phenomena');
            list.append(...featured.map(entry => entry.card));
            if (remaining.length) {
                const more = node('details', '', 'year-detail-more');
                more.open = Boolean(expanded);
                more.append(node('summary', `나머지 ${remaining.length}건 보기`), ...remaining.map(entry => entry.card));
                list.append(more);
            }
            astronomy.append(list);
        }

        const records = filter.value === 'all' || filter.value === 'eclipse' ? (data.historical_records || []) : [];
        if (records.length) {
            const sources = node('div', '', 'year-detail-eclipse-sources');
            sources.append(node('h4', '한국 사료'));
            const ordered = [...records].sort((a, b) => Number(Number(b.month) === month) - Number(Number(a.month) === month));
            for (const record of ordered) {
                const entry = node('div', '', 'year-detail-eclipse-record');
                const label = [record.month ? `음력 ${record.month}월` : '', record.title || '일식 사료'].filter(Boolean).join(' · ');
                if (record.id) {
                    const link = node('button', label, 'year-detail-source-link');
                    link.type = 'button';
                    link.addEventListener('click', recordClick(() => openSideDetail(() => window.openLinkedHistoryRecord?.({
                        id:record.id, type:'source', year, month:record.month, title:record.title
                    })), 'eclipse'));
                    entry.append(link);
                } else entry.append(node('strong', label));
                const text = cleanText(record.original_content || record.content);
                const translation = cleanText(record.translation);
                if (record.source) entry.append(node('small', record.source));
                if (text) entry.append(node('p', text));
                if (translation && translation !== text) entry.append(node('p', translation));
                sources.append(entry);
            }
            astronomy.append(sources);
        } else if (!featured.length) {
            astronomy.append(node('p', naturalRecords === null ? '현상 기록을 불러오는 중…'
                : filter.value === 'all' ? '이 해에 표시할 천문·자연 현상 기록이 없습니다.'
                : '이 해에 선택한 유형의 기록이 없습니다. 아래에서 이전·다음 기록을 찾을 수 있습니다.' , 'year-detail-empty'));
        }
    }

    const monthPoint = (year, month) => (year > 0 ? year - 1 : year) * 12 + month - 1;

    async function searchPhenomenonRecords(query, signal) {
        const matches = [];
        const params = new URLSearchParams({ paged:'1', limit:'100', ...query });
        let offset = 0;
        while (true) {
            params.set('offset', String(offset));
            const page = await readJson(`/api/history/search?${params}`, signal);
            matches.push(...page.records);
            if (!page.hasMore || !page.records.length) return matches;
            offset += page.records.length;
        }
    }

    async function findMoments(kind, signal) {
        if (kind === 'eclipse') return window.eclipseLayer?.loadRecordMoments() || [];
        const category = naturalPhenomena.find(([id]) => id === kind);
        if (!category) return [];
        const [, , pattern, terms] = category;
        const queries = kind === 'flood' ? [{ phenomenon: kind }] : terms.map(q => ({ q }));
        const [pages, events] = await Promise.all([
            Promise.all(queries.map(query => searchPhenomenonRecords(query, signal))),
            window.mapYearDetailData.allEvents()
        ]);
        const filteredEvents = events.filter(event => pattern.test(cleanText(event.title || event.event_name || event.name))
            || pattern.test(cleanText(event.text || event.content || event.description)));
        return [...filteredEvents, ...pages.flat()];
    }

    async function updateFinder() {
        if (panel.hidden) return;
        const kind = filter.value;
        finderTargets = [];
        finderButtons.forEach(button => { button.disabled = true; button.removeAttribute('title'); });
        finderRequest?.abort();
        if (kind === 'all') {
            finderStatus.textContent = '이전·다음으로 찾으려면 유형을 선택하세요.';
            return;
        }
        const controller = new AbortController();
        finderRequest = controller;
        finderStatus.textContent = '기록의 연월을 찾는 중…';
        try {
            let data = finderCache.get(kind);
            if (!data) {
                const rows = await findMoments(kind, controller.signal);
                if (controller.signal.aborted) return;
                const slider = document.getElementById('combinedSlider');
                const unique = new Map();
                const byYear = new Map();
                for (const row of rows) {
                    const year = Number(row.year);
                    if (!year || !Number.isInteger(year)) continue;
                    const month = monthOf(row);
                    const point = monthPoint(year, month || 1);
                    if (point < Number(slider.min) || point > Number(slider.max)) continue;
                    if (!unique.has(point) || month) unique.set(point, { year, month, point });
                    const title = cleanText(row.event_name || row.title) || shorten(cleanText(row.text), 72);
                    if (kind === 'eclipse' || !title) continue;
                    if (!byYear.has(year)) byYear.set(year, []);
                    byYear.get(year).push({ key:String(row._id || title), record:row, title, month });
                }
                data = { moments:[...unique.values()].sort((a, b) => a.point - b.point), byYear };
                finderCache.set(kind, data);
                if (annualAstronomy) renderAstronomy();
            }
            if (controller.signal.aborted || panel.hidden || !currentTime) return;
            const { moments } = data;
            const point = monthPoint(currentTime.year, currentTime.month);
            finderTargets = [moments.findLast(moment => moment.point < point), moments.find(moment => moment.point > point)];
            finderButtons.forEach((button, index) => {
                const target = finderTargets[index];
                button.disabled = !target;
                if (target) button.title = `${target.year < 0 ? '기원전 ' : '서기 '}${Math.abs(target.year)}년${target.month ? ` ${target.month}월` : ' · 월 미상'}`;
            });
            finderStatus.textContent = moments.length
                ? (kind === 'eclipse' ? '일식 사료에 남은 연월을 기준으로 이동합니다.' : '등록된 사료의 검색어 일치 기록을 기준으로 이동합니다.')
                : '선택한 유형의 연월이 있는 기록을 찾지 못했습니다.';
        } catch {
            if (!controller.signal.aborted) finderStatus.textContent = '기록을 검색하지 못했습니다. 유형을 다시 선택해 보세요.';
        }
    }

    filter.addEventListener('change', () => {
        if (annualAstronomy) renderAstronomy();
        updateFinder();
    });
    finderButtons.forEach((button, index) => button.addEventListener('click', () => {
        const target = finderTargets[index];
        if (target) window.goToHistoricalTime(target.year, target.month || 1);
    }));

    function loadYear(year, mapData) {
        loadedYear = year;
        annualAstronomy = null;
        naturalRecords = null;
        duplicateSourceIds = new Set();
        request?.abort();
        const controller = new AbortController();
        request = controller;
        const { signal } = controller;
        for (const container of [astronomy, news]) container.replaceChildren(node('p', '불러오는 중…', 'year-detail-empty'));
        const current = () => !signal.aborted && loadedYear === year && !panel.hidden;
        readJson(`/api/eclipse?year=${year}`, signal)
            .then(data => {
                if (!current()) return;
                annualAstronomy = data;
                renderAstronomy();
            })
            .catch(() => { if (current()) renderList(astronomy, [], '천문 자료를 불러오지 못했습니다.', 3); });

        const results = Array.from({ length: 3 }, () => ({ status: 'pending' }));
        const requests = [
            () => mapData.events(year),
            () => readJson(`/api/history-by-year?year=${year}`, signal),
            () => readJson(`/api/source-records?year=${year}&limit=100`, signal)
        ];
        const settle = (index, result) => {
            if (!current()) return;
            if (index === 2 && result.status === 'fulfilled' && Array.isArray(result.value) && window.sourceRecordDuplicates) {
                const groups = window.sourceRecordDuplicates.group(result.value);
                duplicateSourceIds = new Set(groups.flatMap(group => group.duplicates.map(record => String(record._id))));
                result = { status: 'fulfilled', value: groups.map(group => group.primary) };
            }
            results[index] = result;
            renderNews(year, mapData, results);
            if (results.every(entry => entry.status !== 'pending')) {
                naturalRecords = findNaturalRecords(results);
                if (annualAstronomy) renderAstronomy();
            }
        };
        requests.forEach((load, index) => {
            Promise.resolve().then(load).then(
                value => settle(index, { status: 'fulfilled', value }),
                () => settle(index, { status: 'rejected' })
            );
        });
    }

    toggle.addEventListener('click', () => panel.hidden ? open(toggle) : close());
    panel.querySelector('.year-detail-close').addEventListener('click', close);
    panel.addEventListener('keydown', event => { if (event.key === 'Escape') close(); });
    for (const button of steps) {
        button.addEventListener('click', () => window.mapYearDetailData.step(Number(button.dataset.yearStep)));
    }
    window.yearDetailPanel = {
        refresh,
        invalidateSourceRecords() {
            finderCache.clear();
            loadedYear = undefined;
            refresh();
        }
    };
    function openDefault() {
        if (mobileLayout()) return;
        if (document.body.classList.contains('app-initial-loading')) {
            const observer = new MutationObserver(() => {
                if (document.body.classList.contains('app-initial-loading')) return;
                observer.disconnect();
                if (panel.hidden && !mobileLayout()) open(null);
            });
            observer.observe(document.body, { attributes:true, attributeFilter:['class'] });
        } else open(null);
    }
    openDefault();
})();
