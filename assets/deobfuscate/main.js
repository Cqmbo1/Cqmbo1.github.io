/**
 * @name  Cqmbo Deobfuscator
 * @description  Powerful JS Deobfuscator and Unpacker with Format Support
 * @author  Cqmbo
 * @version  2.0.0
 * @license  MIT
 */

/* globals ClipboardJS */

(function () {
  // Backend gateway that proxies decode requests to the sandboxed decoder
  // service. See requestDecode() below for how it's called.
  var DECODE_API_URL = 'https://backend.cqmbo.workers.dev/api/deobfuscate';

  // Radio values that are all decoded by Unspooler. Unspooler runs IN THE
  // BROWSER (a module Web Worker built from its own source), not on the
  // backend: it is CPU-heavy (a full Babel AST, many passes) and timed out on
  // the server's small CPU. It only parses and rewrites the code, never runs
  // it, and the pasted code never leaves the page. It recognises the
  // obfuscator by itself, so these radios only exist to show what was
  // detected (unspooler-detect.js) and to let you pick one by hand.
  var UNSPOOLER_RADIOS = ['unspooler', 'javascript-obfuscator', 'js-confuser', 'jsdefender', 'jfogs', 'gnirts', 'js-virtualizer'];
  var UNSPOOLER_WORKER_URL = '/assets/deobfuscate/unspooler-worker.js';
  var unspoolerWorker = null;
  var unspoolerPending = null;

  // Stops a run that is still in progress. Its promise rejects with the same
  // "__aborted" marker the fetch path uses, which workerError() ignores.
  function cancelUnspooler() {
    if (unspoolerWorker) {
      unspoolerWorker.terminate();
      unspoolerWorker = null;
    }
    if (unspoolerPending) {
      var pending = unspoolerPending;
      unspoolerPending = null;
      pending.reject({ message: '', __aborted: true });
    }
  }

  // Resolves to the deobfuscated code. A fresh worker per request keeps
  // cancelling trivial (terminate it) and means no time limit applies: a big
  // file just takes as long as it takes on your device.
  function requestUnspooler(code, opts) {
    cancelUnspooler(); // a newer request replaces one still running
    return new Promise(function (resolve, reject) {
      var worker;
      try {
        worker = new Worker(UNSPOOLER_WORKER_URL, { type: 'module' });
      } catch (err) {
        reject(new Error('This browser cannot start the Unspooler worker (module workers are required).'));
        return;
      }
      unspoolerWorker = worker;
      unspoolerPending = { reject: reject };
      worker.onmessage = function (e) {
        if (unspoolerWorker !== worker) return; // superseded
        unspoolerWorker = null;
        unspoolerPending = null;
        worker.terminate();
        var d = e.data || {};
        if (d.ok && d.result && typeof d.result.code === 'string') resolve(d.result.code);
        else reject(new Error(d.error || 'Unspooler failed'));
      };
      worker.onerror = function () {
        if (unspoolerWorker !== worker) return;
        unspoolerWorker = null;
        unspoolerPending = null;
        worker.terminate();
        reject(new Error('Could not load the Unspooler worker (' + UNSPOOLER_WORKER_URL + ').'));
      };
      worker.postMessage({ code: code, options: { rename: !(opts && opts.rename === false) } });
    });
  }

  // https://davidwalsh.name/javascript-debounce-function
  function debounce(func, wait, immediate) {
    var timeout;
    return function () {
      var context = this,
        args = arguments;
      var later = function () {
        timeout = null;
        if (!immediate) func.apply(context, args);
      };
      var callNow = immediate && !timeout;
      clearTimeout(timeout);
      timeout = setTimeout(later, wait);
      if (callNow) func.apply(context, args);
    };
  }

  // https://stackoverflow.com/a/28318964
  function parseFile(file, chunk, done) {
    var fileSize = file.size,
      chunkSize = 64 * 1024,
      offset = 0,
      chunkReaderBlock = null,
      readEventHandler = function (evt) {
        if (evt.target.error == null) {
          chunk(evt.target.result);
        } else {
          return;
        }
        if (offset >= fileSize) {
          done();
          return;
        }
        offset += chunkSize;
        chunkReaderBlock(offset, chunkSize, file);
      };
    chunkReaderBlock = function (_offset, length, _file) {
      var r = new FileReader();
      var blob = _file.slice(_offset, length + _offset);
      r.onload = readEventHandler;
      r.readAsText(blob);
    };
    chunkReaderBlock(offset, chunkSize, file);
  }

  function updateOnlineStatus() {
    if (navigator.onLine) {
      title.classList.remove('offline');
      urlRemove.disabled = false;
      submitRemove.disabled = false;
    } else {
      title.classList.add('offline');
      urlRemove.disabled = true;
      submitRemove.disabled = true;
    }
  }

  function isAllowedTextMime(mime) {
    if (!mime) return true; // Defer to binary-byte check when browser/server omits MIME type
    var type = mime.split(';')[0].trim().toLowerCase();
    if (type.indexOf('text/') === 0) return true;
    if (
      /^application\/(ecmascript|(x-)?javascript|json|ld\+json|xml|xhtml\+xml|x-sh|x-httpd-php|x-typescript|(x-)?yaml|toml|sql|graphql)$/.test(
        type
      )
    ) {
      return true;
    }
    if (/^application\/[\w.+-]+\+(json|xml)$/.test(type)) return true;
    if (type === 'image/svg+xml') return true;
    if (type === 'application/octet-stream') return true; // Common for .mjs/.ts; verified via content check
    return false;
  }

  function isBinaryChunk(str) {
    return str.indexOf('\u0000') !== -1;
  }

  var wrapper = document.getElementById('main_content'),
    input = document.getElementById('input'),
    file = document.getElementById('file'),
    fileName = document.getElementById('fileName'),
    contentLocal = document.getElementById('contentLocal'),
    renderLocal = document.getElementById('renderLocal'),
    formRemove = document.getElementById('formRemove'),
    urlRemove = document.getElementById('urlRemove'),
    submitRemove = document.getElementById('submitRemove'),
    renderRemove = document.getElementById('renderRemove'),
    view = document.getElementById('view'),
    encode = document.getElementsByName('encode'),
    options,
    none = document.getElementById('none'),
    readable = document.getElementById('readable'),
    form = document.de4js,
    packer = form.encode.value,
    temp = '',
    rawInput = '',
    disableAll = function (check) {
      for (var i = 0; i < encode.length; i++) {
        if (encode[i].value === 'nicify') continue;
        encode[i].disabled = check;
      }
    },
    clear = document.getElementById('clear'),
    autoBtn = document.getElementById('auto'),
    isAuto = false,
    preview = document.getElementById('preview'),
    download = document.getElementById('download'),
    clipboard = new ClipboardJS('#copyjs', {
      target: function () {
        return view;
      },
    }),
    title = document.getElementById('title'),
    startEffect = function () {
      view.textContent = '';
      view.classList.add('waiting');
      clear.disabled = true;
      autoBtn.disabled = true;
      disableAll(true);
      options = Array.from(document.querySelectorAll('.de4js-option')).reduce((obj, e) => {
        obj[e.name] = e.checked;
        return obj;
      }, {});
    },
    stopEffect = function () {
      isAuto = false;
      view.classList.remove('waiting');
      clear.disabled = false;
      autoBtn.disabled = false;
      setTimeout(function () {
        disableAll(false);
      }, 0);
    },
    resetCopy = function (trigger) {
      if (!trigger.classList.contains('copied')) return;
      trigger.classList.remove('copied');
    },
    timeReset = function (trigger) {
      setTimeout(function () {
        resetCopy(trigger);
      }, 800);
    },
    externalStyle =
      '*{margin:0;padding:0}html{line-height:1em;background:#1d1f21;color:#c5c8c6}pre{white-space:pre-wrap;word-wrap:break-word;word-break:break-all}.hljs-comment,.hljs-quote{color:#969896}.hljs-variable,.hljs-template-variable,.hljs-tag,.hljs-name,.hljs-selector-id,.hljs-selector-class,.hljs-regexp,.hljs-deletion{color:#d54e53}.hljs-number,.hljs-built_in,.hljs-builtin-name,.hljs-literal,.hljs-type,.hljs-params,.hljs-meta,.hljs-link{color:#e78c45}.hljs-attribute{color:#e7c547}.hljs-string,.hljs-symbol,.hljs-bullet,.hljs-addition{color:#b9ca4a}.hljs-title,.hljs-section{color:#7aa6da}.hljs-keyword,.hljs-selector-tag{color:#c397d8}.hljs{display:block;overflow-x:auto;background:black;color:#eaeaea;padding:.5em}.hljs-emphasis{font-style:italic}.hljs-strong{font-weight:bold}pre{counter-reset:line-numbers;padding:.5em .5em .5em 5em;border-left:1px solid #1d1f21}pre.hljs{padding-left:.5em;border-left:0 none}code::before{counter-increment:line-numbers;content:counter(line-numbers);display:block;position:absolute;left:-3.5em;top:0;width:3em;text-align:right;color:#60686f;white-space:pre;direction:rtl}code{display:block;position:relative;margin-left:3em;padding-left:.5em;min-height:1em;border-left:1px solid #32363b}code::after{content:".";visibility:hidden}html,body,.hljs{background:#030303}',
    externalUrl,
    externalPreview = function (source) {
      if (externalUrl) URL.revokeObjectURL(externalUrl);
      source =
        '<html><head><meta charset="utf-8"><link rel="shortcut icon" type="image/png" href="https://lelinhtinh.github.io/de4js/favicon.png"><title>de4js | Preview</title><style>' +
        externalStyle +
        '</style></head><body><pre class="hljs">' +
        source +
        '</pre></body></html>';
      externalUrl = new Blob([source], { type: 'text/html' });
      externalUrl = URL.createObjectURL(externalUrl);
      preview.classList.add('show');
      preview.href = externalUrl;
    },
    downloadUrl,
    downloadResult = function (source) {
      if (downloadUrl) URL.revokeObjectURL(downloadUrl);
      downloadUrl = new Blob([source], { type: 'text/javascript' });
      downloadUrl = URL.createObjectURL(downloadUrl);
      download.classList.add('show');
      download.href = downloadUrl;
    },
    workerFormat,
    // Replaces the old workerDecode Web Worker: decoding now happens via a
    // fetch() to the backend gateway, so an AbortController stands in for
    // the old worker.terminate() — see requestDecode() and resetAll's
    // cleanup below.
    decodeAbortController,
    workerError = (err) => {
      if (err && err.__aborted) return; // superseded by a newer decode() call, not a real error
      stopEffect();
      view.innerHTML = `<span class="hljs-variable">${err.message}</span>`;
    },
    // Sends { code, method, options } to the Cloudflare Worker gateway and
    // returns a Promise<string> of the decoded result. Replaces the old
    // in-browser workerDecode Web Worker and the direct
    // window.deobfuscator.deobfuscate() call — the actual decoding now runs
    // server-side; this function only sends, receives, and returns the
    // result for display, exactly like every other fetch in this file.
    requestDecode = function (code, method, opts) {
      if (UNSPOOLER_RADIOS.indexOf(method) !== -1) {
        // runs locally; supersede any backend request still in flight
        if (decodeAbortController) {
          decodeAbortController.abort();
          decodeAbortController = undefined;
        }
        return requestUnspooler(code, opts);
      }
      cancelUnspooler(); // supersede a local run still in progress
      if (decodeAbortController) decodeAbortController.abort();
      decodeAbortController = new AbortController();
      return fetch(DECODE_API_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code, method: method, options: opts || {} }),
        signal: decodeAbortController.signal,
      })
        .then(function (res) {
          return res.json().then(function (data) {
            if (!res.ok) {
              throw new Error((data && data.error) || ('Request failed (' + res.status + ')'));
            }
            return data.result;
          });
        })
        .catch(function (err) {
          if (err.name === 'AbortError') {
            // A newer decode() call superseded this one - not a real error,
            // nothing to show the user.
            return Promise.reject({ message: '', __aborted: true });
          }
          throw err;
        });
    },
    format = debounce(function () {
      if (temp === '') return;
      if (!workerFormat) {
        workerFormat = new Worker('https://Cqmbo1.github.io/assets/deobfuscate/worker/format.js');
        workerFormat.addEventListener('message', function (e) {
          if (!e.data.highlight) {
            downloadResult(e.data.result);
            return;
          }
          view.innerHTML = e.data.result;
          externalPreview(e.data.result);
          stopEffect();
        });
        workerFormat.addEventListener('error', workerError);
      }
      startEffect();
      workerFormat.postMessage({
        source: temp,
        options: options,
      });
    }, 250),
    isObfuscatorIO = function (source) {
      let score = 0;
      if (/\bfunction\s+\w+\(\w+,\s*\w+\)\s*\{[\s\S]+?\w+=function\(\w+,\s*\w+\)\s*\{[\s\S]+?return\s+\w+;/.test(source)) score++;
      if (/\bfunction\s+(\w+)\s*\(\)\s*\{\s*var\s+\w+\s*=\s*\[[^\]]+\];\s*\1\s*=\s*function\s*\(\)\s*\{\s*return\s+\w+;\s*\};\s*return\s+\1\(\);\s*\}/.test(source)) score++;
      if (/\bwhile\s*\(\s*!!\[\]\s*\)/.test(source)) score++;
      if (/\w+\[['"]push['"]]\(\w+\[['"]shift['"]]\(\)\)/.test(source)) score++;
      return score >= 3;
    },
    detect = function (source, forceDetect = false) {
      console.log('detect: source=', source);
      const selectedRadioId = localStorage.getItem('selectedRadio');
      if (!forceDetect && selectedRadioId && document.getElementById(selectedRadioId)) {
        console.log('detect: using localStorage radio=', selectedRadioId);
        return document.getElementById(selectedRadioId).value;
      }
      var type = '';
      // Unspooler fingerprints (JS-Confuser, Dean Edwards packer, jfogs, ...).
      // Empty string when unavailable or nothing confident matched.
      var unspoolerType = window.UnspoolerDetect ? window.UnspoolerDetect.pickRadio(source) : '';
      if (/^var\s_\d{4};[\s\n]*var\s_\d{4}\s?=/.test(source)) {
        type = '_numberencode';
      } else if (source.indexOf("/｀ｍ´）ﾉ ~┻━┻   //*´∇｀*/ ['_'];") !== -1) {
        type = 'aaencode';
      } else if (source.indexOf('$={___:++$,$$$$:(![]+"")[$]') !== -1) {
        type = 'jjencode';
      } else if (source.replace(/[[\]()!+]/gm, '').trim() === '') {
        type = 'jsfuck';
      } else if (unspoolerType) {
        // Runs before the loose urlencode/array/eval guesses below, which
        // would otherwise claim e.g. a Dean Edwards packer as plain 'eval'.
        type = unspoolerType;
      } else if (/%[0-9A-Fa-f]{2}/.test(source) && (source.indexOf(' ') === -1 || source.includes('%20'))) {
        type = 'urlencode';
      } else if (isObfuscatorIO(source)) {
        type = 'obfuscatorio';
      } else if (/^var\s+((?![^_a-zA-Z$])[\w$]*)\s*=\s*\[.*?\];/.test(source)) {
        type = 'arrayencode';
      } else if (
        source.startsWith('//Protected by WiseLoop PHP JavaScript Obfuscator') ||
        source.includes(';eval(function(w,i,s,e)')
      ) {
        type = 'wisefunction';
      } else if (source.indexOf('eval(') !== -1) {
        if (/\b(window|document|console)\.\b/i.test(source)) {
          type = '';
        } else {
          type = 'evalencode';
        }
      }
      console.log('detect: type=', type);
      console.log('Test match 1 (lookup function):', /\bfunction\s+\w+\(\w+,\s*\w+\)\s*\{[^}]*?return\s+\w+\(\w+,\s*\w+\);?\s*\}/.test(source));
      console.log('Test match 2 (array-returning closure):', /\bfunction\s+\w+\(\)\s*\{\s*var\s+\w+=\[[^\]]+\];\s*\w+=function\s*\(\)\s*\{\s*return\s+\w+;\s*\};\s*return\s+\w+\(\);\s*\}/.test(source));
      console.log('Test match 3 (while true):', /\bwhile\s*\(\s*!!\[\]\s*\)/.test(source));
      console.log('Test match 4 (shift loop):', /\w+\[['"]push['"]]\(\w+\[['"]shift['"]]\(\)\)/.test(source));
      const checkedRadio = document.querySelector('.magic-radio:checked');
      if (checkedRadio) {
        checkedRadio.checked = false;
      }
      const radioToCheck = document.querySelector('.magic-radio[value="' + type + '"]');
      if (radioToCheck) {
        radioToCheck.checked = true;
      }
      return type;
    },
    decode = debounce(function (forceDetect = false, e) {
      if (rawInput === '') {
        rawInput = input.value.trim();
        temp = rawInput;
      }
      if (rawInput === '') return;

      let isAuto2 = e || isAuto;
      console.log('decode: rawInput=', rawInput, 'temp=', temp, 'isAuto=', isAuto2, 'forceDetect=', forceDetect);
      packer = isAuto2 ? detect(rawInput, forceDetect) : form.encode.value;
      console.log('packer=', packer);

      if (packer === 'nicify') return;

      // Unspooler detected or selected: go straight to Unspooler with untouched
      // rawInput and render the result directly without de4js post-processing.
      if (UNSPOOLER_RADIOS.indexOf(packer) !== -1) {
        if (decodeAbortController) {
          decodeAbortController.abort();
          decodeAbortController = undefined;
        }
        startEffect();
        requestUnspooler(rawInput, options)
          .then(function (result) {
            temp = result;
            readable.value = result;
            view.textContent = result;
            downloadResult(result);
            externalPreview(
              result.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            );
            stopEffect();
          })
          .catch(workerError);
        return;
      }

      // Non-Unspooler paths only: strip comments before de4js processing
      temp = rawInput.replace(/\/\*(?!\s*@de4js)[\s\S]*?\*\/|^[\s\t]*\/\/.*/gm, '');
      if (temp === '') return;

      if (packer === 'obfuscatorio') {
        const config = {
          silent: document.getElementById('silent').checked,
          objectSimplification: {
            isEnabled: document.getElementById('objectSimplification').checked,
            unsafeReplace: true,
          },
          objectPacking: { isEnabled: document.getElementById('objectPacking').checked },
          proxyFunctionInlining: { isEnabled: document.getElementById('proxyFunctionInlining').checked },
          stringRevealing: { isEnabled: document.getElementById('stringRevealing').checked },
          expressionSimplification: { isEnabled: document.getElementById('expressionSimplification').checked },
          constantPropagation: { isEnabled: document.getElementById('constantPropagation').checked },
          reassignmentRemoval: { isEnabled: document.getElementById('reassignmentRemoval').checked },
          sequenceSplitting: { isEnabled: document.getElementById('sequenceSplitting').checked },
          controlFlowRecovery: { isEnabled: document.getElementById('controlFlowRecovery').checked },
          deadBranchRemoval: { isEnabled: document.getElementById('deadBranchRemoval').checked },
          antiTamperRemoval: { isEnabled: document.getElementById('antiTamperRemoval').checked },
          unusedVariableRemoval: { isEnabled: document.getElementById('unusedVariableRemoval').checked },
          propertySimplification: { isEnabled: document.getElementById('propertySimplification').checked },
        };
        startEffect();
        requestDecode(temp, 'obfuscatorio', config)
          .then(function (result) {
            temp = result;
            readable.value = temp;
            format();
          })
          .catch(workerError);
        return;
      }
      if (packer === '') {
        format();
        return;
      }
      startEffect();
      if (!packer) {
        console.error('packer is undefined or empty, cannot decode');
        stopEffect();
        return;
      }
      requestDecode(temp, packer, options)
        .then(function (result) {
          if (result !== temp) {
            temp = result;
            format();
          } else {
            stopEffect();
          }
        })
        .catch(workerError);
    }, 250),
    changeEncode = function (e) {
      var _this = e.target;
      if (_this.name !== 'encode') return;
    },
    dragEnd = function () {
      contentLocal.classList.remove('drop-zone', 'drop-enter');
    },
    uploadFile = function (fileObj) {
      if (!fileObj) return;
      var fragment = new DocumentFragment();
      fileName.textContent = fileObj.name;
      if (!isAllowedTextMime(fileObj.type)) {
        renderLocal.textContent = 'Invalid file type';
        return;
      }
      var fileContent = '';
      var abortedBinary = false;
      renderLocal.textContent = '';
      parseFile(
        fileObj,
        function (data) {
          if (abortedBinary) return;
          if (isBinaryChunk(data)) {
            abortedBinary = true;
            renderLocal.textContent = 'Invalid file type';
            return;
          }
          fileContent += data;
          var txt = document.createTextNode(data);
          fragment.appendChild(txt);
        },
        function () {
          if (abortedBinary) return;
          renderLocal.appendChild(fragment);
          file.value = '';
          input.value = fileContent;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        }
      );
    };

  input.oninput = function () {
    rawInput = input.value.trim();
    temp = rawInput;
    var detected = window.UnspoolerDetect ? window.UnspoolerDetect.pickRadio(rawInput) : '';
    if (detected && UNSPOOLER_RADIOS.indexOf(detected) !== -1) {
      var checked = document.querySelector('.magic-radio:checked');
      if (checked) checked.checked = false;
      var radio = document.querySelector('.magic-radio[value="' + detected + '"]');
      if (radio) radio.checked = true;
    }
    decode(true, false);
  };

  form.addEventListener('change', function (e) {
    rawInput = input.value.trim();
    temp = rawInput;
    changeEncode(e);
    decode(true, false);
  });

  form.addEventListener('click', function (e) {
    rawInput = input.value.trim();
    temp = rawInput;
    changeEncode(e);
    decode(true, false);
  });

  autoBtn.onclick = function () {
    isAuto = true;
    rawInput = input.value.trim();
    temp = rawInput;
    decode(true);
  };

  clipboard.on('success', function (e) {
    e.trigger.classList.add('copied');
    e.clearSelection();
    timeReset(e.trigger);
  });
  clipboard.on('error', function (e) {
    e.trigger.classList.add('selected');
    timeReset(e.trigger);
  });

  clear.onclick = function () {
    input.value = '';
    localStorage.removeItem('savedProgress');
    view.textContent = '';
    file.value = '';
    renderLocal.textContent = '';
    dragEnd();
    fileName.textContent = '';
    renderRemove.textContent = '';
    urlRemove.value = '';
    none.click();
    temp = '';
    rawInput = '';
    stopEffect();
    if (decodeAbortController) {
      decodeAbortController.abort();
      decodeAbortController = undefined;
    }
    cancelUnspooler();
    if (workerFormat) {
      workerFormat.terminate();
      workerFormat = undefined;
    }
    preview.classList.remove('show');
  };

  window.addEventListener('online', updateOnlineStatus);
  window.addEventListener('offline', updateOnlineStatus);
  updateOnlineStatus();

  wrapper.addEventListener('click', function (e) {
    var _this = e.target;
    if (!_this.classList.contains('tab')) return;
    wrapper.querySelector('.tab.active').classList.remove('active');
    _this.classList.add('active');
    wrapper.querySelector('.tab-content.show').classList.remove('show');
    wrapper.querySelector('#content' + _this.dataset.target).classList.add('show');
  });

  file.onchange = function () {
    uploadFile(this.files[0]);
  };

  file.onfocus = function () {
    this.classList.add('has-focus');
  };

  file.onblur = function () {
    this.classList.remove('has-focus');
  };

  document.ondrop = function (e) {
    e.preventDefault();
    dragEnd();
    if (!contentLocal.contains(e.target)) return;
    uploadFile(e.dataTransfer.files[0]);
  };

  document.ondragover = function (e) {
    e.preventDefault();
    contentLocal.classList.add('drop-zone');
  };

  document.ondragend = function (e) {
    e.preventDefault();
    dragEnd();
  };

  document.onkeyup = function (e) {
    if (e.keyCode !== 27) return;
    dragEnd();
  };

  contentLocal.onclick = function () {
    if (!contentLocal.classList.contains('drop-zone')) return;
    dragEnd();
  };

  contentLocal.ondragenter = function (e) {
    e.preventDefault();
    this.classList.add('drop-enter');
  };

  contentLocal.ondragleave = function (e) {
    e.preventDefault();
    this.classList.remove('drop-enter');
  };

  if (formRemove) {
    formRemove.onsubmit = function (e) {
      e.preventDefault();
      var fragment = new DocumentFragment(),
        url = urlRemove.value.trim();
      if (!url) return;
      renderRemove.textContent = '';
      fetch(url)
        .then(function (res) {
          if (!res.ok) {
            throw Error(res.statusText || ('Request failed (' + res.status + ')'));
          }
          var contentType = res.headers.get('content-type') || '';
          if (!isAllowedTextMime(contentType)) {
            throw Error('Invalid file type');
          }
          return res.text();
        })
        .then(function (data) {
          if (isBinaryChunk(data)) {
            throw Error('Invalid file type');
          }
          var txt = document.createTextNode(data);
          fragment.appendChild(txt);
          renderRemove.appendChild(fragment);
          input.value = data;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        })
        .catch(function (err) {
          renderRemove.innerHTML = `<span class="hljs-variable">${err.message}</span>`;
        });
    };
  }

  readable.onchange = function () {
    temp = readable.value;
    format();
  };
})();
