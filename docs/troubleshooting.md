# Troubleshooting

This guide covers common problems when running es3d locally or in the browser. Start with the checks below before opening an issue.

## The development server does not start

- Confirm that Node.js and npm are installed and available on your path.
- Run `npm install` from the repository root so dependencies match `package-lock.json`.
- If port 5173 is already in use, stop the other process or run Vite on a different port.
- Remove `node_modules` and reinstall only if the error points to a broken or incomplete install.

## The page loads but the 3D view is blank

- Check the browser console for WebGL or shader errors and note the first error shown.
- Try a current desktop browser with hardware acceleration enabled.
- Test with one of the included examples before loading your own model, so you can tell whether the problem is in the scene data or the renderer.
- If a model loads in one format but not another, record the file type, file size and where it came from.

## Models look wrong after conversion

- Compare the converted output with the source model in the same viewer.
- Check units, axis direction and texture paths, as these are common sources of scale, rotation and missing material problems.
- Keep the original file unchanged and share a small sample that reproduces the issue when you report it.

## Tests or benchmarks fail

- Run the smallest failing test first and copy the full error output.
- Note your operating system, Node.js version, browser and graphics hardware for benchmark or rendering failures.
- Avoid changing benchmark results by hand. Explain the device and conditions instead.

## Still stuck

Search existing issues first. If you open a new issue, include the es3d version or commit, your environment, steps to reproduce, expected behaviour, actual behaviour and any console or terminal errors. Remove private model data and credentials before sharing logs or files.
