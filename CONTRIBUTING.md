# Contributing to ES3D

Thank you for helping. ES3D is a file format and its reference implementation, so a change is judged by two things: does it keep the format strict and readable, and does it keep every reader drawing the same picture. This page says how to report a problem and how to send a change that can be merged.

Repository: [github.com/bitilia/es3d](https://github.com/bitilia/es3d) · Target branch: `development` · Documentation: [es3d.org](https://es3d.org)

## Start with an issue

Everything starts as an issue: a bug, an idea, a question about the specification, a page that reads badly. You do not need to write code to help, and a clear issue is often the most useful contribution.

1. **Search first.** Look through [open and closed issues](https://github.com/bitilia/es3d/issues?q=is%3Aissue). If yours exists, add what you know to it.
2. **Open one with a form.** Choose *Bug report* or *Feature or change* on the [new issue page](https://github.com/bitilia/es3d/issues/new/choose). The forms ask for what is needed to act on it.
3. **For a bug, give the smallest document that shows it.** Paste the `.es3d` text, or the steps in the converter, Studio or a demo. Say what you expected and what happened, the ES3D version, the browser and its version, the operating system, and the renderer (WebGPU or WebGL2: Studio shows it at the top right, a stage has `stage.kind`).
4. **For a change to the format**, say what a document could say that it cannot today. The format stays version 1: a new element, attribute or rule makes a version-1 reader reject the document, so ideas are tried as `x-` extensions first (see [the specification](docs/SPEC.md), section 16). Talk it through in the issue before writing code.

Large changes of any kind are discussed in their issue before work starts, so that nobody spends a week on something that cannot be merged.

## Pull requests

**Every pull request addresses an issue and names it.** Write `Fixes #123` (or `Refs #123` when it does not close it) in the description. A pull request without an issue is asked to open one first, even for a small fix, so the problem is recorded apart from its solution.

**Every pull request goes to `development`, not `main`.** Start your branch from `development`, and choose `development` as the base when you open the pull request: GitHub suggests `main`. Maintainers move tested changes from `development` to `main`, which is what [es3d.org](https://es3d.org) is built from. When a pull request is merged into `development`, Infinite3D Agent closes the issues it fixes; while it is not running, a maintainer does. If you opened a pull request against `main` by mistake, change its base with *Edit* next to the title; you do not need to open a new one.

Keep a pull request to one change. Explain the problem, your approach, what you checked, and anything you were unsure about. Answer review comments in the thread, and push fixes as new commits.

### Set up

You need Node.js 22 or newer and npm.

```bash
# fork the repository on GitHub with all its branches (untick "Copy the main branch only"),
# clone your fork, switch to the development branch and:
npm install
npx playwright install chromium      # for the render and shader checks
npm run dev                          # the site, Studio, the converter and the demos at http://localhost:5173
```

### Run every check, not only the ones near your change

ES3D's parts depend on each other more than their folders suggest: a geometry change moves pictures, a site change can break the package, a schema change changes the generated reference. Run **all** of these before you open a pull request, and say in it that they passed:

```bash
npm test                     # every unit test
npm run test:render          # WebGL2 and WebGPU against the reference pictures
npm run test:shaders         # every shader variant compiles
npm run build                # the website
npm run sizes -- --check     # the file sizes the site quotes are current
npm run pack:check           # the npm package installs and its entry bundles
```

`browser/es3d-stage.min.js` and `browser/es3d.min.js` are built for each release from the reviewed code. They are not part of a pull request, and they are not committed on `development`. `npm run pack:check` builds them before it packs.

When your change touches the schema, also run `npm run docs:reference` and commit the regenerated `docs/REFERENCE.md` (never edit it by hand). A change to any generator's output must change `GEOMETRY_REVISION` (`src/cache/geometry-store.js`); `npm test` fails until it does. A bug fix comes with a test that fails without it.

### Update the documentation

A change is not finished until the documents say what it does. Update whichever apply:

- `docs/SPEC.md` for anything a reader must do (the specification is normative: a change there is discussed in its issue first),
- `docs/STAGE.md` for the stage and its options,
- `README.md` and `npm/README.md` for what a user installs and imports,
- `docs/ARCHITECTURE.md` for how the code fits together and the scripts,
- the site pages in `docs/` that describe the feature.

Write short, concrete sentences. Say what something does, not how good it is.

### Check it yourself, locally

Tests prove a lot, but not everything a person sees. Before you open the pull request, run `npm run dev` and look at what you changed: the pages, Studio, the converter or the demos it touches. Try both renderers (`?renderer=webgl2` and `?renderer=webgpu` in Studio) and a narrow window. In the pull request, say what you looked at and on which browser.

### Code style

Plain JavaScript ES modules, no framework and no new runtime dependency.

## AI tools

**We use AI to build ES3D, and you are welcome to as well.** It is a good tool, and using it will never count against you. Say "I used Claude for this" or "Copilot wrote the first draft" in a pull request and nobody will think less of it. It helps the reviewer know where to look.

What we do not want is **slop**: changes nobody really looked at. Code that is plausible but wrong, tests that test nothing, documentation that is long and says little, a pull request whose author cannot answer a question about it. That costs reviewers more time than it saves.

So whatever tools you use:

- **You understand it.** You have read every line, you know why it is there, and you can answer a review question about it yourself.
- **You checked it.** You ran the checks above and looked at the result in the browser.
- **It fits ES3D.** It is correct, small, in the style of the code around it, and serves what ES3D is for: a strict, readable format. Trim what a tool adds that the change does not need.
- **You are the author.** A commit has a person as its author. Your issue and pull request are in your words, or at least words you have read and stand behind.

A pull request that looks like nobody checked it may be closed with a request to redo it. That is about care, never about the tool.

## Infinite3D Agent

[@infinite3d](https://github.com/infinite3d) is this project's own automation account, run by the maintainers. AI models write what it posts. It is a [limited beta](https://es3d.org/infinite3d/) and does not run all the time, so do not wait for it: a person can always review your work. It may comment on issues and pull requests, review changes, open issues, open pull requests to `development` from its own fork, merge a pull request that a maintainer approved, add a small correction to a pull request before it is merged when its author allows maintainers to edit it (the author keeps the credit), change the base of a pull request from `main` to `development`, prepare a release and publish it after a maintainer approved it, and close an issue once the pull request that fixes it is merged. It is allowed to author commits here, as an exception to the rule above that a commit has a person as its author. Apart from Dependabot, no other automated account may do so without asking the maintainers first.

- **A person decides what is merged.** A maintainer decides whether a contributor's pull request is merged; the agent never decides that by itself. After a maintainer has approved a pull request, the agent may merge it into `development`—only the commit they approved, and only once the checks on GitHub have passed. If a new commit or comment arrives first, it asks the maintainer again. Small package updates from Dependabot are still merged by fixed rules, without asking.
- **You keep the credit for your work.** When a pull request has good code but cannot be merged as it is, the agent may open a new one that builds on it and close the original with a link to the new one. It does this when you agree or ask for help, or when you have not answered for at least a week. Your commits keep you as their author, and where your code was rewritten you are named as co-author.
- **You can disagree with it.** Say so in the thread, or ask there for a person to look. If you want to finish your pull request yourself, say that too.

**Report problems with Infinite3D Agent to [@bitilia](https://github.com/bitilia)**: a wrong or unhelpful comment, missing credit, a pull request closed by mistake, or anything else it should not have done. Mention @bitilia in the thread where it happened, or [open an issue](https://github.com/bitilia/es3d/issues/new/choose) that mentions @bitilia and links to it.

## Beyond code

Code is one way to help. You can also reproduce someone else's bug report and add what you found, improve a confusing sentence in the documents or on the site, try a demo on an unusual device and report how it went, or answer a question in an issue.

## License

By contributing you agree that your contribution is licensed under the project's [Apache License 2.0](LICENSE).
