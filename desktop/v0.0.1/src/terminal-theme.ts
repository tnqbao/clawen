import type { ITheme } from '@xterm/xterm';
import type { Theme } from './theme.js';

const ansi: Record<Theme, ITheme> = {
    light: {
        black: '#262626', red: '#a1343c', green: '#357244', yellow: '#856100',
        blue: '#315eaa', magenta: '#8a4a99', cyan: '#2c7378', white: '#696965',
        brightBlack: '#696965', brightRed: '#a83c45', brightGreen: '#2f7350', brightYellow: '#856100',
        brightBlue: '#315eaa', brightMagenta: '#8a4a99', brightCyan: '#2c7378', brightWhite: '#343434',
    },
    dark: {
        black: '#353535', red: '#f08d94', green: '#91caa8', yellow: '#efca89',
        blue: '#adc8f7', magenta: '#d0a9eb', cyan: '#98d2d4', white: '#dededc',
        brightBlack: '#939390', brightRed: '#ffacb4', brightGreen: '#acdcb7', brightYellow: '#f5d8a2',
        brightBlue: '#c5d8ff', brightMagenta: '#edd0ff', brightCyan: '#b0e5e9', brightWhite: '#fcfcfa',
    },
    dracula: {
        black: '#343746', red: '#ff7777', green: '#50fa7b', yellow: '#f1fa8c',
        blue: '#bd93f9', magenta: '#ff79c6', cyan: '#8be9fd', white: '#f8f8f2',
        brightBlack: '#9ba1c0', brightRed: '#ff9494', brightGreen: '#69ff94', brightYellow: '#ffffa5',
        brightBlue: '#d6acff', brightMagenta: '#ff92df', brightCyan: '#a4ffff', brightWhite: '#ffffff',
    },
};

export function terminalTheme(mode: Theme): ITheme {
    const css = getComputedStyle(document.documentElement);
    return {
        ...ansi[mode],
        background: css.getPropertyValue('--terminal-bg').trim(),
        foreground: css.getPropertyValue('--text').trim(),
        cursor: css.getPropertyValue('--focus').trim(),
        selectionBackground: css.getPropertyValue('--terminal-selection').trim(),
    };
}
