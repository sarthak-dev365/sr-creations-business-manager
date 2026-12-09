// Small progressive enhancements: mobile sidebar, copy buttons, live order
// total, flash dismissal, printing and the service worker.

(function () {
  var body = document.body;
  var sidebar = document.getElementById('sidebar');
  var scrim = document.querySelector('[data-close-sidebar]');

  function openNav() {
    if (!sidebar) return;
    sidebar.classList.add('is-open');
    body.classList.add('nav-open');
  }
  function closeNav() {
    if (!sidebar) return;
    sidebar.classList.remove('is-open');
    body.classList.remove('nav-open');
  }

  document.querySelectorAll('[data-toggle-sidebar]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (sidebar && sidebar.classList.contains('is-open')) closeNav();
      else openNav();
    });
  });
  if (scrim) scrim.addEventListener('click', closeNav);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeNav();
  });

  // flash messages
  document.querySelectorAll('.flash-close').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var el = btn.closest('.flash');
      if (el) el.remove();
    });
  });
  document.querySelectorAll('.flash').forEach(function (el) {
    setTimeout(function () {
      el.style.transition = 'opacity .4s ease, transform .4s ease';
      el.style.opacity = '0';
      el.style.transform = 'translateY(-4px)';
      setTimeout(function () {
        el.remove();
      }, 420);
    }, 9000);
  });

  // copy to clipboard
  document.querySelectorAll('[data-copy]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var target = document.querySelector(btn.getAttribute('data-copy'));
      if (!target) return;
      var text = target.value !== undefined ? target.value : target.textContent.trim();
      var done = function () {
        var original = btn.innerHTML;
        btn.textContent = 'Copied';
        setTimeout(function () {
          btn.innerHTML = original;
        }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done).catch(fallback);
      } else {
        fallback();
      }
      function fallback() {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.setAttribute('readonly', 'readonly');
        ta.style.position = 'absolute';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
        } catch (e) {
          /* ignore */
        }
        ta.remove();
        done();
      }
    });
  });

  // select the whole value (payment links, UPI IDs)
  document.querySelectorAll('[data-select]').forEach(function (el) {
    el.addEventListener('focus', function () {
      el.select();
    });
    el.addEventListener('click', function () {
      el.select();
    });
  });

  // confirm before destructive submits
  document.querySelectorAll('[data-confirm]').forEach(function (el) {
    var form = el.tagName === 'FORM' ? el : el.closest('form');
    if (!form) return;
    form.addEventListener('submit', function (event) {
      if (!window.confirm(el.getAttribute('data-confirm'))) event.preventDefault();
    });
  });

  // print
  document.querySelectorAll('[data-print]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      window.print();
    });
  });

  // live order total on the order form
  var rate = document.querySelector('[data-calc="rate"]');
  var discount = document.querySelector('[data-calc="discount"]');
  var gst = document.querySelector('[data-calc="gst"]');
  var out = document.getElementById('order-total');

  function toNumber(value) {
    var n = parseFloat(String(value || '').replace(/[^0-9.]/g, ''));
    return isFinite(n) ? n : 0;
  }
  function recalc() {
    if (!rate || !out) return;
    var taxable = Math.max(toNumber(rate.value) - toNumber(discount && discount.value), 0);
    var total = taxable + (taxable * toNumber(gst && gst.value)) / 100;
    out.textContent = '₹' + total.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  [rate, discount, gst].forEach(function (el) {
    if (el) el.addEventListener('input', recalc);
  });
  recalc();


  // ---- direct uploads -----------------------------------------------------
  // Forms marked data-direct-upload ask the server for a one-time upload URL,
  // send the file straight to storage, then post the storage key back. In the
  // local build the server answers "local" and the form submits normally.
  document.querySelectorAll('form[data-direct-upload]').forEach(function (form) {
    form.addEventListener('submit', function (event) {
      if (form.dataset.directDone === '1') return;
      var input = form.querySelector('input[type=file]');
      if (!input || !input.files || !input.files.length) return;
      var file = input.files[0];
      var csrfField = form.querySelector('input[name=csrf]');
      var purpose = form.dataset.purpose || 'order-file';
      var isExpense = purpose === 'expense-document';
      event.preventDefault();

      var button = form.querySelector('button[type=submit]');
      var label = button ? button.textContent : '';
      if (button) {
        button.disabled = true;
        button.textContent = 'Uploading...';
      }

      var body = new URLSearchParams();
      body.set('csrf', csrfField ? csrfField.value : '');
      body.set('purpose', purpose);
      body.set('filename', file.name);
      body.set('mime', file.type || '');
      body.set('size', String(file.size));

      fetch('/admin/uploads/sign', { method: 'POST', body: body, credentials: 'same-origin' })
        .then(function (res) {
          return res.json().then(function (info) {
            if (!res.ok) throw new Error(info.message || 'Could not start the upload.');
            return info;
          });
        })
        .then(function (info) {
          if (info.mode === 'local') {
            form.dataset.directDone = '1';
            form.submit();
            return null;
          }
          return fetch(info.uploadUrl, {
            method: info.method || 'PUT',
            headers: info.headers || {},
            body: file,
          }).then(function (res) {
            if (!res.ok) throw new Error('The file did not upload (HTTP ' + res.status + ').');
            return info;
          });
        })
        .then(function (info) {
          if (!info) return;
          function set(name, value) {
            var field = form.querySelector('input[name="' + name + '"]');
            if (field) field.value = value;
          }
          set(isExpense ? 'document_key' : 'storage_key', info.key);
          set(isExpense ? 'document_name' : 'original_name', file.name);
          set(isExpense ? 'document_mime' : 'mime', file.type || 'application/octet-stream');
          set(isExpense ? 'document_size' : 'size', String(file.size));
          form.dataset.directDone = '1';
          form.submit();
        })
        .catch(function (err) {
          window.alert(err.message || 'The upload failed. Please try again.');
          if (button) {
            button.disabled = false;
            button.textContent = label;
          }
        });
    });
  });

  // service worker for the installable app
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('/sw.js').catch(function () {
        /* offline support is optional */
      });
    });
  }
})();
