// Mount the terminal view only when the user opens it. The shell itself starts
// only after the view's explicit directory picker and Open button.
const button = document.getElementById('terminalButton') as HTMLButtonElement;
const dialog = document.getElementById('terminalDialog') as HTMLDialogElement;
const frame = document.getElementById('terminalFrame') as HTMLIFrameElement;
const hide = document.getElementById('hideTerminal') as HTMLButtonElement;

button.addEventListener('click', () => {
    if (!frame.hasAttribute('src')) frame.src = 'terminal.html';

    if (!dialog.open) dialog.showModal();
});

hide.addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => button.focus());

export {};
