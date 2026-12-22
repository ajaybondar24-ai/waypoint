import { Game } from './src/Game.js';

const canvas = document.getElementById('game-canvas');
const fatal = document.getElementById('fatal');

try {
  new Game({ canvas }).start();
} catch (error) {
  console.error(error);
  if (fatal) {
    fatal.textContent = 'Could not start the game. Your browser may not support WebGL.';
    fatal.hidden = false;
  }
}
