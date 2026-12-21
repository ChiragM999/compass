import { app, dialog, clipboard } from 'electron';
import cleanStack from 'clean-stack';
import ensureError from 'ensure-error';
import COMPASS_ICON from './icon';

function redactDiagnostic(text: string): string {
  return text
    .replace(/mongodb(?:\+srv)?:\/\/[^\s"'<>]+/gi, '<connection string>')
    .replace(
      /(--(?:password|passphrase)(?:=|\s+))(?:"[^"]*"|'[^']*'|\S+)/gi,
      '$1<credentials>'
    );
}

async function handleError(err: Error): Promise<void> {
  err = ensureError(err);
  const stack = redactDiagnostic(cleanStack(err.stack || ''));

  const detail = `${app.getName()} version ${app.getVersion()}\nStacktrace:\n${stack}`;
  const message = `${app.getName()} has encountered an unexpected error`;

  // eslint-disable-next-line no-console
  console.error(`${message}: ${detail}`);

  const showErrorMessageBox = async () => {
    const { response } = await dialog.showMessageBox({
      type: 'error',
      buttons: [
        'OK',
        process.platform === 'darwin' ? 'Copy Error' : 'Copy error',
      ],
      icon: COMPASS_ICON,
      defaultId: 0,
      noLink: true,
      message: message,
      detail: detail,
    });

    if (response === 1) {
      clipboard.writeText(`${message}\n${stack}`).catch(() => {
        // Ignore if it failed for some reason
      });
      return;
    }

    if (response === 0) {
      app.quit();
      return;
    }
  };

  // Dialog can't be used until app emits a `ready` event
  await app.whenReady();
  await showErrorMessageBox();
}

export { handleError, redactDiagnostic };
