// Babel only asks for it when presets have browser targets, which the shell has not
export default function () {
  throw new Error('browserslist is not bundled');
}
