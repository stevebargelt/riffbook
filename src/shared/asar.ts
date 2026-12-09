// The packaged app keeps its code in `app.asar`, an archive only Electron's own `fs` can read
// into. A file another program is given (a binary to run, a script Node runs that then finds
// files beside itself) is unpacked beside it, in `app.asar.unpacked`, and given from there.

const inside = /([\\/])app\.asar([\\/])/;

/** `file` as unpacked beside `app.asar` when it lies inside the archive; otherwise `file` itself. */
export function outsideAsar(file: string): string {
  return file.replace(inside, "$1app.asar.unpacked$2");
}
