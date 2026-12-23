// <button data-copy="id"> copies the text of that element. The outcome is
// written into the .copy-note beside it, for eyes and screen readers alike.

for (const button of document.querySelectorAll('[data-copy]')) {
  const source = document.getElementById(button.dataset.copy);
  const note = button.parentElement.querySelector('.copy-note');
  let timer = 0;
  button.addEventListener('click', async () => {
    clearTimeout(timer);
    note.textContent = '';
    try {
      await navigator.clipboard.writeText(source.textContent.trim());
      note.textContent = 'Copied. Paste it into your assistant.';
      timer = setTimeout(() => (note.textContent = ''), 4000);
    } catch {
      // select it, so that one key press copies it
      getSelection().selectAllChildren(source);
      note.textContent = 'The browser did not allow copying. The text is selected: copy it from here.';
    }
  });
}
