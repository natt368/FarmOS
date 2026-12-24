/* Google Drive screens: settings pane, folder browser, restore list, loading on a new computer. */
(function () {
  'use strict';
  var FP = window.FP, ui = FP.ui, h = ui.h, add = ui.add, fmt = ui.fmt, drive = FP.drive, store = FP.store;

  function folderLink() { return 'https://drive.google.com/drive/folders/' + encodeURIComponent(drive.cfg.folderId); }
  function report(e) { ui.toast(e && e.message ? e.message : 'That did not work. Try again.', true); }

  function chooseFolder(done) {
    drive.connect().then(function () {
      var trail = [{ id: 'root', name: 'My Drive' }], picked = null;
      ui.dialog('Choose the backup folder', function (body, close) {
        function here() { return trail[trail.length - 1]; }
        function use(folder) {
          close();
          drive.setFolder(folder).then(function () {
            ui.toast('Backups go to ' + drive.cfg.folderPath + '.', true);
            if (done) done();
          }, report);
        }
        function open(folder) { trail.push(folder); render(); }
        function render() {
          picked = null;
          body.textContent = '';
          var listBox = h('ul', { class: 'picker' }, h('li', { class: 'muted' }, 'Loading folders…'));
          var useOne = h('button', { type: 'button', class: 'btn', disabled: true, onclick: function () { use(picked); } }, 'Use folder');
          var openOne = h('button', { type: 'button', class: 'btn', disabled: true, onclick: function () { open(picked); } }, 'Open');
          add(body, [
            h('nav', { class: 'crumbs', 'aria-label': 'Folder path' }, trail.map(function (f, i) {
              return [i ? ' / ' : '', h('button', { type: 'button', class: 'linkish', onclick: function () { trail = trail.slice(0, i + 1); render(); } }, f.name)];
            })),
            listBox,
            h('div', { class: 'actions' },
              h('button', { type: 'button', class: 'btn', onclick: function () {
                var name = window.prompt('Name of the new folder', 'Farm Pro backups');
                if (name && name.trim()) drive.createFolder(here().id, name.trim()).then(open, report);
              } }, 'New folder…'),
              openOne, useOne,
              here().id !== 'root' ? h('button', { type: 'button', class: 'btn primary', onclick: function () { use(here()); } }, 'Use this folder') : null)
          ]);
          var at = here().id;
          drive.listFolders(at).then(function (folders) {
            if (here().id !== at) return;
            listBox.textContent = '';
            if (!folders.length) listBox.appendChild(h('li', { class: 'muted' }, 'No folders in here.'));
            folders.forEach(function (f) {
              var row = h('button', { type: 'button', class: 'pick', 'aria-pressed': 'false',
                onclick: function () {
                  if (picked && picked.id === f.id) return open(f);
                  picked = f; useOne.disabled = openOne.disabled = false;
                  listBox.querySelectorAll('.pick').forEach(function (b) { b.setAttribute('aria-pressed', String(b === row)); });
                },
                ondblclick: function () { open(f); },
                onkeydown: function (e) { if (e.key === 'Enter') { e.preventDefault(); open(f); } }
              }, f.name, f.note ? h('span', { class: 'muted' }, f.note) : null);
              listBox.appendChild(h('li', {}, row));
            });
          }, function (e) { listBox.textContent = ''; listBox.appendChild(h('li', { class: 'muted' }, e.message)); });
        }
        render();
      });
    }, report);
  }

  function restoreDialog() {
    if (!drive.configured()) return report(new Error('Connect Google Drive and choose a folder first.'));
    drive.connect().then(function () {
      ui.dialog('Restore from Google Drive', function (body, close) {
        body.appendChild(h('p', { class: 'muted' }, 'Loading backups…'));
        drive.listRestorePoints().then(function (files) {
          body.textContent = '';
          if (!files.length) return body.appendChild(h('p', {}, 'There are no backups in this folder yet.'));
          add(body, [h('p', {}, 'Pick the day to go back to. Every computer takes the restored version.'),
            h('ul', { class: 'picker' }, files.map(function (f) {
              var p = f.appProperties || {};
              return h('li', {}, h('button', { type: 'button', class: 'pick', onclick: function () {
                ui.confirm('Replace all records?', 'Replace all records with the backup saved ' + fmt.when(f.modifiedTime) + '?', 'Replace records', true)
                  .then(function (ok) {
                    if (!ok) return;
                    close();
                    drive.restore(f).then(function () { ui.toast('Restored the backup saved ' + fmt.when(f.modifiedTime) + '.', true); }, report);
                  });
              } },
              h('strong', {}, p.farmpro === 'daily' ? 'Daily copy, ' + fmt.date(p.day) : 'Latest backup'),
              h('span', { class: 'muted' }, 'Saved ' + fmt.when(f.modifiedTime) + (p.device ? ' on ' + p.device : '') + (f.size ? ', ' + fmt.size(+f.size) : ''))));
            }))]);
        }, function (e) { body.textContent = e.message; });
      });
    }, report);
  }

  /* New computer: sign in, find the folder that already holds the backup, load it. */
  function connectAndLoad() {
    if (!drive.clientId()) { location.hash = '#settings'; return ui.toast('Add the Google Client ID first.', true); }
    drive.connect().then(function () {
      return drive.findFarmFolders();
    }).then(function (found) {
      function use(f) {
        return drive.setFolder({ id: f.id, name: f.path.split(' / ').pop() }).then(function () {
          ui.toast('Loaded from ' + f.path + '.', true);
        });
      }
      if (!found.length) {
        ui.toast('No Farm Pro backup was found in this account. Choose the folder to use.', true);
        return chooseFolder();
      }
      if (found.length === 1) return use(found[0]);
      ui.dialog('Which backup folder?', function (body, close) {
        body.appendChild(h('ul', { class: 'picker' }, found.map(function (f) {
          return h('li', {}, h('button', { type: 'button', class: 'pick', onclick: function () { close(); use(f).catch(report); } },
            h('strong', {}, f.path), h('span', { class: 'muted' }, f.name + ', last saved ' + fmt.when(f.saved))));
        })));
      });
    }).catch(report);
  }

  /* What happened after a manual "Back up now". */
  function backupNow() {
    drive.backupNow(true).then(function (r) {
      if (r && r.offline) return ui.toast('No internet. Your changes are saved here and go to Drive when it is back.', true);
      var c = drive.cfg, file = c.lastFile;
      if (drive.status.state !== 'saved' || !file) return ui.toast(drive.status.detail || 'There is nothing to back up yet.', true);
      ui.dialog('Backed up', function (body, close) {
        add(body, [
          h('dl', { class: 'facts' },
            h('dt', {}, 'Folder'), h('dd', {}, c.folderPath || c.folderName),
            h('dt', {}, 'Account'), h('dd', {}, c.email || 'Signed in'),
            h('dt', {}, 'File'), h('dd', {}, file.link ? h('a', { href: file.link, target: '_blank', rel: 'noopener' }, file.name) : file.name),
            h('dt', {}, 'Size'), h('dd', {}, fmt.size(file.size))),
          h('div', { class: 'actions' },
            h('a', { class: 'btn', href: folderLink(), target: '_blank', rel: 'noopener' }, 'Open the folder in Google Drive'),
            h('button', { type: 'button', class: 'btn primary', onclick: close }, 'Done'))
        ]);
      });
    }, report);
  }

  function setupSteps() {
    var origin = location.origin === 'null' ? 'https://<owner>.github.io' : location.origin;
    return h('details', { class: 'steps' },
      h('summary', {}, 'How to get a Client ID (one time, about 5 minutes)'),
      h('ol', {},
        h('li', {}, 'Go to console.cloud.google.com and create a project.'),
        h('li', {}, 'Under APIs & Services, open Library and turn on the Google Drive API.'),
        h('li', {}, 'Set up the OAuth consent screen: choose External, enter an app name and email, and add each manager’s Google address as a test user.'),
        h('li', {}, 'Under Credentials, create an OAuth client ID of type Web application. Under Authorized JavaScript origins add ', h('code', {}, origin), ' (no path after it).'),
        h('li', {}, 'Copy the Client ID into the box above, or into js/config.js so every computer has it.'),
        h('li', {}, 'The first sign-in shows an “unverified app” warning. Choose Continue.')));
  }

  /* The Google Drive part of Settings. */
  function pane(redraw) {
    var c = drive.cfg;
    var box = h('section', { class: 'panel' }, h('h2', {}, 'Google Drive backup'));
    if (!drive.available()) {
      add(box, [h('p', {}, 'Google Drive works when the app is opened from its website (https), not from a file on this computer.')]);
      return box;
    }
    if (c.clientId || drive.clientId()) drive.loadGis().catch(function () {});

    var idInput = h('input', { type: 'text', id: 'client-id', value: c.clientId || '', autocomplete: 'off', spellcheck: 'false',
      placeholder: FP.CONFIG.googleClientId ? 'Already set for this site' : 'ends in .apps.googleusercontent.com',
      onchange: function () { c.clientId = idInput.value.trim(); drive.save(); drive.startup(); redraw(); } });

    function check(key, label) {
      return h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: c[key], onchange: function (e) {
        c[key] = e.target.checked; drive.save(); drive.schedule();
      } }), label);
    }

    add(box, [
      h('label', { class: 'field' }, h('span', {}, 'Google Client ID'), idInput),
      setupSteps(),
      h('dl', { class: 'facts' },
        h('dt', {}, 'Account'), h('dd', {}, c.email || 'Not connected', ' ',
          c.email
            ? h('button', { type: 'button', class: 'linkish', onclick: function () {
              ui.confirm('Disconnect Google Drive?', 'This computer stops backing up. The files in Drive stay where they are.', 'Disconnect', true)
                .then(function (ok) { if (ok) { drive.disconnect(); redraw(); } });
            } }, 'Disconnect')
            : h('button', { type: 'button', class: 'linkish', disabled: !drive.clientId(), onclick: function () { drive.connect().then(redraw, report); } }, 'Connect')),
        h('dt', {}, 'Folder'), h('dd', {}, c.folderPath || c.folderName || 'None chosen', ' ',
          h('button', { type: 'button', class: 'linkish', disabled: !drive.clientId(), onclick: function () { chooseFolder(redraw); } }, 'Choose folder…'))),
      check('auto', 'Back up automatically after changes'),
      check('loadOnOpen', 'Load the latest backup from Google Drive when Farm Pro opens'),
      h('label', { class: 'field narrow' }, h('span', {}, 'Daily copies to keep'),
        h('input', { type: 'number', min: '1', max: '90', value: c.keepDaily, onchange: function (e) {
          c.keepDaily = Math.min(90, Math.max(1, parseInt(e.target.value, 10) || 14)); drive.save(); e.target.value = c.keepDaily;
        } })),
      h('div', { class: 'actions start' },
        h('button', { type: 'button', class: 'btn primary', disabled: !drive.configured(), onclick: backupNow }, 'Back up now'),
        h('button', { type: 'button', class: 'btn', disabled: !drive.configured(), onclick: restoreDialog }, 'Restore from Google Drive…'),
        h('button', { type: 'button', class: 'btn', disabled: !drive.clientId(), onclick: connectAndLoad }, 'Load from Google Drive')),
      h('p', { class: 'muted', role: 'status' }, drive.statusText() + (drive.status.detail ? '. ' + drive.status.detail : '') +
        (c.lastBackup ? ' Last Drive backup ' + fmt.when(c.lastBackup) + '.' : ''))
    ]);
    return box;
  }

  var banner = null;
  drive.onSigninFailed(function () {
    if (banner) return;
    function close() { banner.remove(); banner = null; }
    banner = document.body.appendChild(h('div', { class: 'banner', role: 'status' },
      h('span', {}, 'Google Drive sign-in did not finish, so the latest backup is not loaded yet. Allow pop-ups for this site so it happens by itself.'),
      h('button', { type: 'button', class: 'btn primary', onclick: function () {
        drive.connect().then(function () { close(); drive.sync(); }, report);
      } }, 'Connect'),
      h('button', { type: 'button', class: 'btn', onclick: close }, 'Not now')));
  });
  drive.onNotice(function (text) { ui.toast(text, true); });

  Object.assign(drive, { pane: pane, chooseFolder: chooseFolder, restoreDialog: restoreDialog, connectAndLoad: connectAndLoad, backupNowDialog: backupNow, folderLink: folderLink });
})();
