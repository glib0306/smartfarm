// The Material UI (MUI v5) theme of the four SmartFarm apps. One theme per app: its accent colour (ERP ocean blue,
// MES emerald, CPS violet, Server teal, or the colour the user picked under Appearance), the light or dark scheme and
// the density. The values reproduce the look of the interface mock-ups (index.css): Segoe UI at 14 px, rounded
// 10-16 px corners, flat buttons without capitals, light borders instead of shadows, compact tables.
import { alpha, createTheme, Theme } from '@mui/material/styles';
import { ACCENTS } from '../components/uiPrefs';

export interface ThemeInput {
  /** the accent key (uiPrefs ACCENTS: emerald, ocean, violet, teal, sunset, rose) */
  accent: string;
  dark?: boolean;
  compact?: boolean;
}

/** the element dialogs and menus are put in: the app frame (it carries data-accent), else the page body */
export function portalHost(): HTMLElement {
  return (document.querySelector('[data-accent]') as HTMLElement | null) || document.body;
}

const FONT = '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';

/** the colours of both schemes, as in index.css (light) and its html.sf-dark rules (dark) */
const SCHEME = {
  light: { bg: '#f3f6f4', paper: '#ffffff', paper2: '#f6f9f7', ink: '#1d2a22', ink2: '#4c5d52', ink3: '#7b8a80', line: '#e3e9e5', line2: '#d8e0da' },
  dark: { bg: 'rgb(31, 42, 36)', paper: 'rgb(24, 33, 28)', paper2: 'rgb(36, 48, 41)', ink: '#e6eee9', ink2: '#c9d6ce', ink3: '#93a59a', line: 'rgba(255, 255, 255, 0.11)', line2: 'rgba(255, 255, 255, 0.16)' }
};

export function appTheme({ accent, dark = false, compact = false }: ThemeInput): Theme {
  const a = ACCENTS.find((x) => x.key === accent) || ACCENTS[0];
  const c = dark ? SCHEME.dark : SCHEME.light;
  const small = compact ? 'small' : 'medium';
  return createTheme({
    palette: {
      mode: dark ? 'dark' : 'light',
      primary: { main: a.color, contrastText: '#ffffff' },
      secondary: { main: a.second, contrastText: '#ffffff' },
      success: { main: '#2f9e44' },
      error: { main: '#d64545' },
      warning: { main: '#e0a100' },
      info: { main: '#2a78d6' },
      background: { default: c.bg, paper: c.paper },
      text: { primary: c.ink, secondary: c.ink2, disabled: c.ink3 },
      divider: c.line
    },
    typography: {
      fontFamily: FONT,
      fontSize: 14,
      htmlFontSize: 16,
      button: { textTransform: 'none', fontWeight: 600 },
      h1: { fontSize: 26, fontWeight: 700 },
      h2: { fontSize: 20, fontWeight: 700 },
      h3: { fontSize: 15, fontWeight: 700 },
      h4: { fontSize: 14, fontWeight: 700 },
      subtitle1: { fontSize: 14, fontWeight: 600 },
      body1: { fontSize: 14 },
      body2: { fontSize: 13 },
      caption: { fontSize: 12, color: c.ink3 }
    },
    shape: { borderRadius: 10 },
    spacing: compact ? 6 : 8,
    components: {
      MuiButtonBase: { defaultProps: { disableRipple: false } },
      // dialogs, menus and pop-overs open inside the app frame, so its CSS variables (accent, scheme) reach them
      MuiModal: { defaultProps: { container: portalHost } },
      MuiPopover: { defaultProps: { container: portalHost } },
      MuiPopper: { defaultProps: { container: portalHost } },
      MuiButton: {
        defaultProps: { disableElevation: true, size: small, variant: 'outlined', color: 'inherit' },
        styleOverrides: {
          root: { borderRadius: 10, whiteSpace: 'nowrap', minWidth: 0 },
          outlined: { borderColor: c.line2, backgroundColor: c.paper, '&:hover': { backgroundColor: c.paper2, borderColor: c.line2 } },
          containedPrimary: { '&:hover': { filter: 'brightness(0.92)', backgroundColor: a.color } },
          sizeSmall: { padding: '2px 10px', fontSize: 12.5 }
        }
      },
      MuiIconButton: { defaultProps: { size: 'small' } },
      MuiTextField: { defaultProps: { size: 'small', variant: 'outlined' } },
      MuiFormControl: { defaultProps: { size: 'small' } },
      MuiSelect: { defaultProps: { size: 'small' } },
      MuiOutlinedInput: {
        styleOverrides: {
          root: { borderRadius: 8, backgroundColor: dark ? c.paper2 : '#ffffff', '& .MuiOutlinedInput-notchedOutline': { borderColor: c.line2 } },
          input: { padding: compact ? '4px 8px' : '6px 10px' },
          inputSizeSmall: { padding: compact ? '4px 8px' : '6px 10px' },
          // a multi-line field pads its root, not the text area (else the padding counts twice)
          multiline: { padding: compact ? '4px 8px' : '6px 10px' },
          inputMultiline: { padding: 0 }
        }
      },
      MuiInputLabel: { styleOverrides: { root: { fontSize: 13 } } },
      MuiTabs: {
        styleOverrides: {
          root: { minHeight: 40 },
          indicator: { height: 3, borderRadius: 3, backgroundColor: a.color }
        }
      },
      MuiTab: {
        styleOverrides: {
          root: { textTransform: 'none', minHeight: 40, padding: compact ? '6px 10px' : '8px 14px', fontSize: 14, fontWeight: 500, color: c.ink2, borderRadius: 10,
            '&.Mui-selected': { color: a.color, fontWeight: 600 } }
        }
      },
      MuiPaper: { defaultProps: { elevation: 0 }, styleOverrides: { root: { backgroundImage: 'none' } } },
      MuiCard: {
        defaultProps: { elevation: 0 },
        styleOverrides: { root: { borderRadius: 14, border: '1px solid ' + c.line, boxShadow: dark ? 'none' : '0 1px 2px rgba(20,40,25,.05), 0 4px 14px rgba(20,40,25,.04)' } }
      },
      MuiDialog: { styleOverrides: { paper: { borderRadius: 16, backgroundColor: c.paper } } },
      MuiDialogTitle: { styleOverrides: { root: { fontSize: 16, fontWeight: 700, padding: '14px 18px' } } },
      MuiDialogContent: { styleOverrides: { root: { padding: '8px 18px 14px' } } },
      MuiDialogActions: { styleOverrides: { root: { padding: '10px 18px 14px', gap: 8 } } },
      MuiTableCell: {
        styleOverrides: {
          root: { fontSize: 13, lineHeight: 'normal', padding: compact ? '4px 8px' : '6px 8px', borderBottom: '1px solid ' + c.line, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' },
          head: { fontWeight: 600, color: c.ink2, backgroundColor: c.paper2 }
        }
      },
      MuiTableRow: {
        styleOverrides: {
          root: { '&.MuiTableRow-hover:hover > td': { backgroundColor: alpha(a.color, dark ? 0.12 : 0.06) },
            '&.Mui-selected > td, &.Mui-selected:hover > td': { backgroundColor: alpha(a.color, dark ? 0.22 : 0.12) } }
        }
      },
      MuiChip: { defaultProps: { size: 'small' }, styleOverrides: { root: { borderRadius: 10, fontWeight: 600 }, sizeSmall: { height: 22, fontSize: 12 } } },
      MuiAlert: { styleOverrides: { root: { borderRadius: 12, fontSize: 13.5 } } },
      MuiTooltip: { styleOverrides: { tooltip: { fontSize: 12 } } },
      MuiMenu: { styleOverrides: { paper: { borderRadius: 12, border: '1px solid ' + c.line } } },
      MuiLinearProgress: { styleOverrides: { root: { borderRadius: 4, height: 6 } } },
      MuiSwitch: { defaultProps: { size: 'small' } },
      MuiCheckbox: { defaultProps: { size: 'small' } },
      MuiRadio: { defaultProps: { size: 'small' } }
    }
  });
}

/** the default accent of each app (as in its shell definition) */
export const APP_ACCENT: Record<string, string> = { erp: 'ocean', mes: 'emerald', cps: 'violet', server: 'teal' };
