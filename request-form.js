// The client's request form page. It opens from a private link (request-form.html?t=<token>), asks the
// client-request-form function for what Sphynx is waiting on, and lets the client fill in every item in one place.
// Each answer is saved on its own, so nothing is lost if they leave and come back. Everything from the server is
// put on the page as plain text, never as HTML.
(function () {
    'use strict';
    var ENDPOINT = 'https://kexnnpwjerrnsmifauuo.supabase.co/functions/v1/client-request-form';
    var app = document.getElementById('app');

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }
    function show(children) { app.replaceChildren.apply(app, children); }
    function message(title, body, kind) {
        var card = el('div', 'card ' + (kind || 'notice'));
        card.appendChild(el('h2', '', title));
        card.appendChild(el('p', 'muted', body));
        show([card]);
    }

    var token = new URLSearchParams(window.location.search).get('t') || '';
    if (!token) { message('This link is not complete', 'Please use the link from your email, or ask us to send it again.', 'error'); return; }

    // Resolves with an error message, or '' when it worked.
    function save(itemId, value) {
        return fetch(ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ t: token, itemId: itemId, value: value }) })
            .then(function (res) {
                if (res.ok) return '';
                return res.json().then(function (b) { return (b && b.message) || 'We could not save that. Please try again.'; }, function () { return 'We could not save that. Please try again.'; });
            }, function () { return 'We could not reach the server. Check your connection and try again.'; });
    }

    fetch(ENDPOINT + '?t=' + encodeURIComponent(token))
        .then(function (res) {
            if (res.status === 404) { message('This link is no longer active', 'Please ask us for a new link.', 'error'); return null; }
            if (!res.ok) throw new Error('bad status');
            return res.json();
        })
        .then(function (data) { if (data) render(data); })
        .catch(function () { message('Something went wrong', 'We could not load this page. Please try again in a moment.', 'error'); });

    function render(data) {
        var items = Array.isArray(data.items) ? data.items : [];
        var answers = data.answers || {};
        var head = el('div', '');
        head.appendChild(el('h1', '', data.title || 'What we need from you'));
        head.appendChild(el('div', 'muted', data.clientName || ''));
        if (data.intro) { var intro = el('p', ''); intro.textContent = data.intro; intro.style.whiteSpace = 'pre-wrap'; head.appendChild(intro); }
        var progress = el('div', 'muted'); progress.id = 'progress';
        head.appendChild(progress);
        var nodes = [head];

        function updateProgress() {
            var got = items.filter(function (i) { return answers[i.id]; }).length;
            progress.textContent = got === items.length ? 'Everything has been received. Thank you!' : got + ' of ' + items.length + ' received';
        }

        var card = el('div', 'card');
        var lastGroup = null;
        items.forEach(function (item) {
            if (item.group && item.group !== lastGroup) { card.appendChild(el('div', 'muted group-title', item.group)); lastGroup = item.group; }
            var row = el('div', 'item');
            row.appendChild(el('div', 'label', item.label));
            if (item.hint) row.appendChild(el('div', 'muted hint', item.hint));
            var box = el('textarea');
            box.placeholder = 'Paste a link (Google Drive, Dropbox...) or type your answer';
            box.value = answers[item.id] ? answers[item.id].value : '';
            var status = el('div', 'status');
            var send = el('button', 'send', answers[item.id] ? 'Update' : 'Send');
            send.type = 'button';
            if (answers[item.id]) row.classList.add('got');
            send.addEventListener('click', function () {
                var value = box.value.trim();
                status.className = 'status'; status.textContent = '';
                if (!value) { status.className = 'status problem'; status.textContent = 'Please fill this in first.'; return; }
                send.disabled = true; status.textContent = 'Saving...';
                save(item.id, value).then(function (err) {
                    send.disabled = false;
                    if (err) { status.className = 'status problem'; status.textContent = err; return; }
                    answers[item.id] = { value: value };
                    row.classList.add('got'); send.textContent = 'Update'; status.textContent = 'Saved. Thank you!';
                    updateProgress();
                });
            });
            row.appendChild(box); row.appendChild(send); row.appendChild(status);
            card.appendChild(row);
        });
        nodes.push(card);
        if (data.contactEmail) {
            var foot = el('p', 'muted', 'Questions? Reply to your email or write to ');
            var a = el('a', '', data.contactEmail); a.href = 'mailto:' + data.contactEmail; foot.appendChild(a);
            nodes.push(foot);
        }
        updateProgress();
        show(nodes);
    }
})();
