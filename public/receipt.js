const maxBytes = 5 * 1024 * 1024;
const signatures = {
  'image/png': [137, 80, 78, 71, 13, 10, 26, 10],
  'image/jpeg': [255, 216, 255],
};

export function mountReceipt({ onChange, onError, onChecking }) {
  const $ = (id) => document.getElementById(id);
  const fileInput = $('receipt-file');
  const dropArea = $('drop-area');
  const image = $('receipt-image');
  let selection = null;
  let version = 0;
  let checking = false;
  let disabled = false;

  function render() {
    const { file, url } = selection || {};
    $('file-summary').hidden = !file;
    $('preview-placeholder').hidden = !!file;
    $('preview-details').hidden = !file;
    image.hidden = !file;
    if (file) {
      image.src = url;
      $('file-name').textContent = file.name;
      $('preview-name').textContent = file.name;
      $('preview-size').textContent = Math.ceil(file.size / 1024) + ' KiB';
    } else image.removeAttribute('src');
  }

  function availability() {
    for (const id of ['choose-file', 'remove-file']) $(id).disabled = disabled;
    $('use-sample').disabled = checking || disabled;
    onChecking(checking);
  }

  function replace(entry) {
    if (selection) URL.revokeObjectURL(selection.url);
    selection = entry;
    render();
    onChange(entry?.file || null);
  }

  async function select(load, sample = false) {
    const sequence = ++version;
    checking = true;
    onError('');
    availability();
    $('receipt-status').textContent = 'Checking receipt.';
    let url;
    try {
      const file = await load();
      if (!file.size || file.size > maxBytes) throw new Error('Choose a receipt image up to 5 MiB.');
      const signature = signatures[file.type];
      if (!signature) throw new Error('Choose a PNG or JPEG image.');
      const header = new Uint8Array(await file.slice(0, signature.length).arrayBuffer());
      if (!signature.every((byte, index) => byte === header[index])) throw new Error('This file does not match its image format.');
      url = URL.createObjectURL(file);
      const candidate = new Image();
      candidate.src = url;
      await candidate.decode();
      if (sequence !== version) return;
      replace({ file, url });
      url = undefined;
      if (sample && !$('categories').querySelector(':checked')) {
        $('categories').querySelector('[value="gym"]').checked = true;
      }
      $('receipt-status').textContent = file.name + ' ready to submit.';
    } catch (error) {
      if (sequence === version) onError(error instanceof DOMException ? 'The receipt image could not be opened.' : error.message);
    } finally {
      if (url) URL.revokeObjectURL(url);
      if (sequence === version) {
        checking = false;
        availability();
      }
    }
  }

  $('choose-file').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const [file] = fileInput.files;
    fileInput.value = '';
    if (file && !disabled) void select(() => file);
  });
  $('use-sample').addEventListener('click', () => void select(async () => {
    const response = await fetch('/reimbursements/samples/forma-athletics.png');
    if (!response.ok) throw new Error('The sample could not be loaded. Choose a receipt or try again.');
    return new File([await response.blob()], 'forma-athletics.png', { type: 'image/png' });
  }, true));
  $('remove-file').addEventListener('click', () => {
    version++;
    checking = false;
    replace(null);
    availability();
    onError('');
    $('receipt-status').textContent = 'Receipt removed.';
    $('choose-file').focus();
  });

  const isFileDrag = (event) => Array.from(event.dataTransfer?.types || []).includes('Files');
  for (const name of ['dragenter', 'dragover']) dropArea.addEventListener(name, (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy';
    dropArea.classList.toggle('is-dragging', !disabled);
  });
  dropArea.addEventListener('dragleave', (event) => {
    if (!dropArea.contains(event.relatedTarget)) dropArea.classList.remove('is-dragging');
  });
  dropArea.addEventListener('drop', (event) => {
    if (!isFileDrag(event)) return;
    event.preventDefault();
    dropArea.classList.remove('is-dragging');
    if (disabled) return;
    const files = event.dataTransfer.files;
    if (files.length === 1) void select(() => files[0]);
    else onError('Choose one receipt at a time.');
  });

  return {
    clear() {
      version++;
      checking = false;
      replace(null);
      availability();
    },
    setDisabled(value) {
      disabled = value;
      availability();
    },
  };
}
