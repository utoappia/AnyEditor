import './styles/main.css';
import { App } from './app';

const app = new App();
app.mount(document.getElementById('app')!);

if (import.meta.env.DEV) {
  (window as any).app = app;
}
