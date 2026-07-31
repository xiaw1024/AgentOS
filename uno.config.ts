import { defineConfig, presetWind3 } from 'unocss'

export default defineConfig({
  presets: [presetWind3()],
  theme: {
    colors: {
      canvas: 'hsl(var(--ui-canvas) / <alpha-value>)',
      sidebar: 'hsl(var(--ui-sidebar) / <alpha-value>)',
      surface: 'hsl(var(--ui-surface) / <alpha-value>)',
      elevated: 'hsl(var(--ui-elevated) / <alpha-value>)',
      line: 'hsl(var(--ui-line) / <alpha-value>)',
      'line-strong': 'hsl(var(--ui-line-strong) / <alpha-value>)',
      ink: 'hsl(var(--ui-ink) / <alpha-value>)',
      muted: 'hsl(var(--ui-muted) / <alpha-value>)',
      subtle: 'hsl(var(--ui-subtle) / <alpha-value>)',
      primary: 'hsl(var(--ui-primary) / <alpha-value>)',
      success: 'hsl(var(--ui-success) / <alpha-value>)',
      warning: 'hsl(var(--ui-warning) / <alpha-value>)',
      danger: 'hsl(var(--ui-danger) / <alpha-value>)',
    },
  },
  safelist: [
    'message-user',
    'message-assistant',
    'message-system',
    'message-tool',
  ],
  shortcuts: {
    'app-frame': 'grid h-full grid-cols-[84px_minmax(0,1fr)] bg-canvas text-ink select-none',
    rail: 'z-10 flex min-h-0 flex-col border-r border-line/60 bg-sidebar/95 px-2.5 pb-3 pt-4 backdrop-blur-xl',
    'brand-mark':
      'mx-auto mb-6 grid h-11 w-11 shrink-0 place-items-center rounded-2xl bg-gradient-to-tr from-primary to-primary/80 text-sm font-800 tracking-wider text-white shadow-xl shadow-primary/25 ring-1 ring-white/20 transition-all duration-300 hover:scale-105 hover:shadow-primary/40',
    'rail-nav': 'flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-0.5',
    'rail-link':
      'relative flex min-h-13 flex-col items-center justify-center gap-1.5 rounded-2xl border border-transparent px-1.5 py-2.5 text-[10px] font-600 text-muted/80 no-underline transition-all duration-200 hover:bg-elevated/70 hover:text-ink active:scale-96',
    'rail-icon':
      'grid h-6 w-6 place-items-center text-current opacity-75 transition-all duration-200 group-hover:opacity-100 group-hover:scale-110',
    'rail-footer': 'flex shrink-0 flex-col items-center gap-1.5 px-1 pt-3 text-center text-[9px] font-550 text-subtle/80',
    'app-content': 'h-full min-w-0 overflow-hidden',
    eyebrow: 'mb-1 block text-[10px] font-700 uppercase tracking-[0.14em] text-primary',
    'header-actions': 'flex flex-wrap items-center justify-end gap-2',

    'chat-layout':
      'grid h-full min-h-0 grid-cols-[250px_minmax(420px,1fr)_330px] overflow-hidden lt-xl:grid-cols-[230px_minmax(390px,1fr)]',
    'conversation-sidebar':
      'min-w-0 overflow-hidden border-r border-line/60 bg-sidebar/70 backdrop-blur-2xl',
    'sidebar-heading': 'flex h-20 items-center justify-between border-b border-line/60 px-5 bg-sidebar/40',
    'conversation-list': 'h-[calc(100%-5rem)] overflow-y-auto p-2.5',
    'chat-main': 'grid h-full min-h-0 min-w-0 grid-rows-[5rem_minmax(0,1fr)_auto] overflow-hidden bg-canvas',
    'chat-header':
      'flex items-center justify-between border-b border-line/60 bg-canvas/75 px-7 py-3 backdrop-blur-2xl z-10',
    'message-timeline': 'min-h-0 overflow-y-auto overscroll-contain px-[clamp(24px,7vw,96px)] pb-12 pt-8',
    message: 'mx-auto mb-8 max-w-3xl animate-fade-in',
    'message-user': 'flex flex-col items-end',
    'message-assistant': 'flex flex-col items-start',
    'message-system': 'flex flex-col items-start',
    'message-tool': 'flex flex-col items-start',
    'message-content': 'w-full whitespace-pre-wrap break-words text-sm leading-relaxed text-ink',
    'pulse-label': 'ml-1.5 font-600 text-success animate-pulse',
    'composer-wrap': 'bg-gradient-to-t from-canvas via-canvas/95 to-transparent px-[clamp(20px,5vw,72px)] pb-6 pt-4 backdrop-blur-sm',
    'attachment-row': 'mx-auto mb-2.5 flex max-w-3xl flex-wrap items-center gap-2',
    'composer-hint': 'mx-auto mt-2.5 max-w-3xl text-center text-[10px] text-subtle/80 font-500',
    'run-inspector': 'overflow-hidden border-l border-line/60 bg-sidebar/70 backdrop-blur-2xl lt-xl:hidden',
    'inspector-heading': 'flex h-20 items-center justify-between border-b border-line/60 px-5 bg-sidebar/40',
    'run-summary': 'border-b border-line/60 px-5 py-3.5 bg-surface/30',
    'event-list': 'h-[calc(100%-5rem)] overflow-y-auto p-3',
    'event-dot': 'h-2 w-2 rounded-full bg-primary shadow-[0_0_6px_hsl(var(--ui-primary)/0.6)]',

    'resource-page': 'grid h-full grid-cols-[270px_minmax(0,1fr)]',
    'resource-list': 'min-w-0 overflow-y-auto border-r border-line/60 bg-sidebar/70 backdrop-blur-xl pb-4',
    'editor-page': 'h-full overflow-y-auto',
    'settings-page': 'h-full overflow-y-auto',
    'page-header':
      'sticky top-0 z-5 flex min-h-20 items-center justify-between border-b border-line/60 bg-canvas/80 px-8 py-3.5 backdrop-blur-2xl',
    'form-sections': 'mx-auto my-7 flex w-[min(1060px,calc(100%-48px))] flex-col gap-6',
    'settings-section': 'mx-auto my-8 flex w-[min(1060px,calc(100%-48px))] flex-col gap-6',
    mono: 'font-mono text-[11px]',
    'error-text': '!text-danger font-600',
    'settings-heading': 'mb-4 flex items-center justify-between gap-4',
    'settings-page-header': 'w-full',
    'provider-settings': 'my-8',
    'provider-layout': 'grid grid-cols-[230px_minmax(0,1fr)] gap-5',
    'provider-tabs': 'flex flex-col gap-2',
    active: '!border-primary/50 !bg-primary/12 !text-primary font-600 shadow-sm',
  },
  preflights: [
    {
      getCSS: () => `
        :root {
          color-scheme: dark;
          font-family: Inter, "Segoe UI Variable", "PingFang SC", "Microsoft YaHei UI", system-ui, -apple-system, sans-serif;
          font-synthesis: none;
          --ui-canvas: 224 28% 6%;
          --ui-sidebar: 222 26% 8%;
          --ui-surface: 222 22% 11%;
          --ui-elevated: 220 20% 15%;
          --ui-line: 220 16% 19%;
          --ui-line-strong: 219 15% 27%;
          --ui-ink: 220 25% 95%;
          --ui-muted: 218 14% 70%;
          --ui-subtle: 218 11% 50%;
          --ui-primary: 250 84% 67%;
          --ui-success: 158 68% 52%;
          --ui-warning: 39 94% 62%;
          --ui-danger: 352 88% 67%;
        }
        :root[data-theme="light"] {
          color-scheme: light;
          --ui-canvas: 220 26% 97%;
          --ui-sidebar: 220 26% 99%;
          --ui-surface: 0 0% 100%;
          --ui-elevated: 220 22% 94%;
          --ui-line: 220 18% 87%;
          --ui-line-strong: 220 15% 75%;
          --ui-ink: 224 30% 12%;
          --ui-muted: 220 12% 40%;
          --ui-subtle: 220 10% 56%;
          --ui-primary: 250 75% 58%;
          --ui-success: 158 72% 35%;
          --ui-warning: 35 92% 40%;
          --ui-danger: 352 74% 48%;
        }
        *, *::before, *::after { box-sizing: border-box; }
        html, body, #app { width: 100%; height: 100%; margin: 0; overflow: hidden; }
        body {
          background:
            radial-gradient(circle at 50% -10%, hsl(var(--ui-primary) / 0.14), transparent 45%),
            radial-gradient(circle at 90% 80%, hsl(var(--ui-primary) / 0.05), transparent 40%),
            hsl(var(--ui-canvas));
          color: hsl(var(--ui-ink));
          -webkit-font-smoothing: antialiased;
        }
        h1, h2, h3, h4, p { margin-top: 0; }
        h1, h2 { letter-spacing: -0.03em; }
        h1, h2, h3 { color: hsl(var(--ui-ink)); font-weight: 700; }
        code, pre, .mono { font-family: "Cascadia Code", "SFMono-Regular", Consolas, monospace; }
        ::-webkit-scrollbar { width: 8px; height: 8px; }
        ::-webkit-scrollbar-thumb { border: 2px solid transparent; border-radius: 999px; background: hsl(var(--ui-line-strong) / 0.8); background-clip: padding-box; }
        ::-webkit-scrollbar-thumb:hover { background: hsl(var(--ui-muted) / 0.8); background-clip: padding-box; }
        ::-webkit-scrollbar-track { background: transparent; }

        .sidebar-heading h1 { margin: 0; font-size: 22px; font-weight: 800; background: linear-gradient(135deg, hsl(var(--ui-ink)), hsl(var(--ui-muted))); -webkit-background-clip: text; -webkit-text-fill-color: transparent; }
        .chat-header h2, .inspector-heading h2 { margin: 0; font-size: 17px; font-weight: 750; }
        .message > header { margin-bottom: 8px; color: hsl(var(--ui-subtle)); font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; }
        .message-user .message-content {
          width: auto;
          max-width: 80%;
          border: 1px solid hsl(var(--ui-primary) / 0.25);
          border-radius: 20px 20px 4px 20px;
          background: linear-gradient(135deg, hsl(var(--ui-primary) / 0.18), hsl(var(--ui-primary) / 0.08));
          padding: 12px 18px;
          box-shadow: 0 4px 20px hsl(var(--ui-primary) / 0.08);
        }
        .message-assistant .message-content,
        .message-system .message-content,
        .message-tool .message-content {
          border-radius: 20px;
          border: 1px solid hsl(var(--ui-line) / 0.6);
          background: hsl(var(--ui-surface) / 0.75);
          padding: 16px 20px;
          box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
          backdrop-filter: blur(12px);
        }
        .run-summary dl { margin: 0; }
        .run-summary dl div { display: grid; grid-template-columns: 68px 1fr; gap: 8px; margin: 7px 0; font-size: 11px; }
        .run-summary dt { color: hsl(var(--ui-subtle)); font-weight: 600; }
        .run-summary dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
        .run-summary + .event-list { height: calc(100% - 185px); }
        .event-list time { color: hsl(var(--ui-subtle)); font-size: 9.5px; }
        .event-list pre {
          max-height: 280px;
          overflow: auto;
          border: 1px solid hsl(var(--ui-line));
          border-radius: 12px;
          background: hsl(var(--ui-canvas) / 0.8);
          padding: 12px;
          color: hsl(var(--ui-muted));
          font-size: 10px;
          line-height: 1.6;
          white-space: pre-wrap;
        }
        .resource-list .sidebar-heading { position: sticky; z-index: 2; top: 0; background: hsl(var(--ui-sidebar) / 0.95); backdrop-filter: blur(20px); }
        .page-header h1, .page-header h2 { margin: 0; font-size: 23px; font-weight: 800; }
      `,
    },
  ],
})
