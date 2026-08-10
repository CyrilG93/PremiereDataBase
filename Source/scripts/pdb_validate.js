#!/usr/bin/env node

// Validate the extension source without requiring extra dependencies.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Resolve all paths relative to the Source directory.
const sourceRoot = path.resolve(__dirname, '..');
const packageJsonPath = path.join(sourceRoot, 'package.json');
const manifestPath = path.join(sourceRoot, 'CSXS', 'manifest.xml');
const readmePath = path.resolve(sourceRoot, '..', 'README.md');
const macInstallerPath = path.join(sourceRoot, 'install_macos.sh');
const filesToParse = [
    path.join(sourceRoot, 'client', 'js', 'main.js'),
    path.join(sourceRoot, 'client', 'js', 'fileOperations.js'),
    path.join(sourceRoot, 'host', 'index.jsx')
];
const requiredHtmlHooks = [
    'databaseRootsList',
    'addDatabaseRootBtn',
    'newFolderBtn',
    'addToDbBtn',
    'assignFolderModal',
    'assignFolderCurrent',
    'contextAssignFolder',
    'assignTagsModal',
    'assignTagsInput',
    'contextAssignTags',
    'assignLabelModal',
    'assignLabelPalette',
    'contextAssignLabel',
    'showLabelSwatchesCheckbox',
    'addSingleImportToTimeline',
    'sizeSlider',
    'volumeSlider'
];
const failures = [];

// Read a UTF-8 text file and report a useful error if it is missing.
function readText(filePath) {
    try {
        return fs.readFileSync(filePath, 'utf8');
    } catch (error) {
        failures.push(`Unable to read ${filePath}: ${error.message}`);
        return '';
    }
}

// Compile a script to catch syntax errors without executing extension code.
function validateScriptSyntax(filePath) {
    const source = readText(filePath);
    if (!source) {
        return;
    }

    try {
        new vm.Script(source, { filename: filePath });
    } catch (error) {
        failures.push(`Syntax error in ${filePath}: ${error.message}`);
    }
}

// Ensure the manifest and package versions stay aligned with the README badge.
function validateVersionConsistency() {
    const packageJson = readText(packageJsonPath);
    const manifestXml = readText(manifestPath);
    const readme = readText(readmePath);

    const packageVersionMatch = packageJson.match(/"version"\s*:\s*"([^"]+)"/);
    const manifestVersionMatch = manifestXml.match(/ExtensionBundleVersion="([^"]+)"/);
    const readmeBadgeMatch = readme.match(/version-([0-9.]+)-blue/);

    const packageVersion = packageVersionMatch ? packageVersionMatch[1] : '';
    const manifestVersion = manifestVersionMatch ? manifestVersionMatch[1] : '';
    const readmeVersion = readmeBadgeMatch ? readmeBadgeMatch[1] : '';

    if (!packageVersion || !manifestVersion || !readmeVersion) {
        failures.push('Could not read version values from package.json, manifest.xml, or README.md.');
        return;
    }

    if (packageVersion !== manifestVersion || packageVersion !== readmeVersion) {
        failures.push(`Version mismatch detected: package=${packageVersion}, manifest=${manifestVersion}, readme=${readmeVersion}`);
    }
}

// Check that the HTML still exposes the hooks required by the multi-root UI.
function validateHtmlHooks() {
    const html = readText(path.join(sourceRoot, 'client', 'index.html'));

    requiredHtmlHooks.forEach((hookId) => {
        if (!html.includes(`id="${hookId}"`)) {
            failures.push(`Missing required HTML hook: ${hookId}`);
        }
    });
}

// Execute the host import bridge with a percent-bearing filename to prevent URI regressions.
function validatePercentPathImport() {
    const hostPath = path.join(sourceRoot, 'host', 'index.jsx');
    const encodedPaths = [];
    const importedPaths = [];
    const payloadContents = new Map();
    const existingMediaPaths = new Set();

    // Mimic ExtendScript URI handling closely enough to verify encoding and native path recovery.
    function MockFile(uriPath) {
        encodedPaths.push(uriPath);
        const decodedPath = decodeURI(uriPath);
        this.exists = existingMediaPaths.has(decodedPath) || payloadContents.has(decodedPath);
        this.fsName = /^[A-Za-z]:\//.test(decodedPath)
            ? decodedPath.replace(/\//g, '\\')
            : decodedPath;
        this.open = function openFile() {
            return payloadContents.has(decodedPath);
        };
        this.read = function readFile() {
            return payloadContents.get(decodedPath) || '';
        };
        this.close = function closeFile() {};
    }

    const sandbox = {
        $: {
            os: 'Macintosh',
            writeln: function writeln() {}
        },
        File: MockFile,
        app: {
            project: {
                rootItem: {},
                importFiles: function importFiles(filePaths) {
                    importedPaths.push(...filePaths);
                    return true;
                }
            }
        },
        JSON,
        ProjectItemType: {
            BIN: 2
        }
    };

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(hostPath), sandbox, { filename: hostPath });

        const macSourcePath = '/tmp/50% mix.mov';
        const windowsSourcePath = 'C:/Media/50% mix.mov';
        const ordinaryWindowsPath = 'D:/E/_Assets/Sound Effects/Awkward Name.mp3';
        const payloadPath = '/tmp/premiere-database-import.json';
        existingMediaPaths.add(macSourcePath);
        existingMediaPaths.add(windowsSourcePath);
        existingMediaPaths.add(ordinaryWindowsPath);
        payloadContents.set(payloadPath, JSON.stringify([
            {
                name: '50% mix.mov',
                path: macSourcePath,
                binPath: ''
            },
            {
                name: '50% mix.mov',
                path: windowsSourcePath,
                binPath: ''
            },
            {
                name: 'Awkward Name.mp3',
                path: ordinaryWindowsPath,
                binPath: '',
                mediaType: 'audio',
                addToTimeline: true
            }
        ]));

        const encodedPayloadPath = Buffer.from(payloadPath, 'utf8').toString('base64');
        const result = JSON.parse(sandbox.DataBase_importFilesFromPayloadFileBase64(encodedPayloadPath));

        const pathsArePreserved = importedPaths[0] === macSourcePath
            && importedPaths[1] === 'C:\\Media\\50% mix.mov'
            && importedPaths[2] === ordinaryWindowsPath;
        const percentSignsAreEscaped = encodedPaths.includes('/tmp/50%25 mix.mov')
            && encodedPaths.includes('C:/Media/50%25 mix.mov');
        const ordinaryPathStaysNative = encodedPaths.includes(ordinaryWindowsPath);
        const timelineIsDeferred = result.results[2].timelineRequested === true
            && typeof result.results[2].timeline === 'undefined';

        if (result.totalImported !== 3 || !pathsArePreserved || !percentSignsAreEscaped
            || !ordinaryPathStaysNative || !timelineIsDeferred) {
            failures.push('File-backed imports do not preserve native paths and literal percent signs.');
        }
    } catch (error) {
        failures.push(`File-backed import validation failed: ${error.message}`);
    }
}

// Reject CRLF in the macOS installer because it corrupts the bash shebang.
function validateMacInstallerLineEndings() {
    const installer = readText(macInstallerPath);

    if (!installer.startsWith('#!/bin/bash\n')) {
        failures.push('macOS installer must start with a LF-only #!/bin/bash shebang.');
    }

    if (installer.includes('\r')) {
        failures.push('macOS installer must use LF line endings only.');
    }
}

// Ensure the shared volume control remains connected to every media backend.
function validatePlaybackVolumeControl() {
    const mainScript = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const requiredVolumeHooks = [
        'playbackVolume: 50',
        'function pdb_applyPlaybackVolume',
        'ws.setVolume(settings.playbackVolume / 100)',
        'videoEl.volume = settings.playbackVolume / 100',
        "getElementById('volumeSlider').addEventListener('input'"
    ];

    requiredVolumeHooks.forEach((hook) => {
        if (!mainScript.includes(hook)) {
            failures.push(`Missing playback volume integration: ${hook}`);
        }
    });
}

// Keep the client-side recovery path present so raw CEP failures are not parsed as JSON.
function validateImportBridgeRecovery() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const hostSource = readText(path.join(sourceRoot, 'host', 'index.jsx'));
    const requiredMarkers = [
        "var PDB_EVALSCRIPT_ERROR = 'EvalScript error.'",
        'var PDB_DIRECT_IMPORT_MAX_COMMAND_LENGTH = 12000;',
        'function pdb_ensureHostBridgeReady()',
        'function pdb_getLastHostStage()',
        'function pdb_encodeUtf8Base64(value)',
        'function pdb_addImportedMediaToTimeline(importedResult)',
        'for (let attempt = 0; attempt < 4; attempt++)',
        'function pdb_createImportPayloadFile(filesJson)',
        'function pdb_importPayloadThroughHost(payloadPath, filesJson)',
        "transport = 'direct-base64';",
        'DataBase_importFilesToProjectBase64',
        'DataBase_addImportedMediaToTimelineBase64',
        "'Host stage:', hostStage",
        'Import response was not valid JSON.'
    ];

    requiredMarkers.forEach((marker) => {
        if (!clientSource.includes(marker)) {
            failures.push(`Missing import bridge recovery marker: ${marker}`);
        }
    });

    if (!hostSource.includes('function findProjectItemRecursively(parentItem, nativePath, mediaName)')) {
        failures.push('Missing recursive ProjectItem lookup for deferred timeline placement.');
    }
}

// Keep explicit file and folder destinations wired into the normal import pipeline.
function validateImportFolderAssignments() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const requiredMarkers = [
        'importFolderAssignments: []',
        'importFolderHistory: []',
        'function pdb_normalizePremiereBinPath',
        'function pdb_getAssignedImportBinPath',
        'function pdb_getCurrentImportAssignmentPaths',
        'function pdb_openAssignFolderModal',
        "document.getElementById('contextAssignFolder').addEventListener('click', pdb_openAssignFolderModal)",
        'const assignedBinPath = pdb_getAssignedImportBinPath(file);',
        "currentAssignmentEl.textContent = `${t('modal.assignFolderCurrent')} ${currentAssignmentPaths[0]}`;",
        'if (shouldPrefixRootBin && !hasAssignedBinPath)'
    ];

    requiredMarkers.forEach((marker) => {
        if (!clientSource.includes(marker)) {
            failures.push(`Missing custom Premiere folder assignment marker: ${marker}`);
        }
    });
}

// Verify Add to DB resolves the folder currently shown in the database browser.
function validateAddToDatabaseCurrentFolder() {
    const clientPath = path.join(sourceRoot, 'client', 'js', 'main.js');
    const panelWindow = {};
    const sandbox = {
        window: panelWindow,
        document: {
            readyState: 'loading',
            getElementById: function getElementById() { return null; },
            addEventListener: function addEventListener() {}
        },
        console: { log: function log() {}, warn: function warn() {}, error: function error() {} },
        require,
        setTimeout: function setTimeout() { return 0; },
        clearTimeout: function clearTimeout() {},
        localStorage: { getItem: function getItem() { return null; }, setItem: function setItem() {} },
        CSS: { escape: function escape(value) { return value; } },
        JSON, Map, Set, Date, Math, String, Number, Array, Object, RegExp, Error
    };
    panelWindow.window = panelWindow;

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(clientPath), sandbox, { filename: clientPath });
        sandbox.settings = { databaseRoots: [{ id: 'root-a', name: 'Database', path: '/Database' }] };
        sandbox.currentDatabaseId = 'root-a';
        sandbox.currentPath = 'Elements/Audio';

        if (sandbox.pdb_getCurrentDatabaseFolder() !== path.join('/Database', 'Elements/Audio')) {
            failures.push('Add to DB does not target the folder currently open in the database browser.');
        }
    } catch (error) {
        failures.push(`Add to DB current-folder validation failed: ${error.message}`);
    }
}

// Verify direct Premiere clips stay flat while selected Premiere bins keep their hierarchy.
function validateAddToDatabaseSelectionStructure() {
    const hostPath = path.join(sourceRoot, 'host', 'index.jsx');
    const directClip = {
        type: 1,
        name: 'Episode 13.mp3',
        treePath: '/Project/AUDIO/Episode 13.mp3',
        getMediaPath: function getMediaPath() { return '/media/Episode 13.mp3'; }
    };
    const binClip = {
        type: 1,
        name: 'Logo Richelet.jpg',
        treePath: '/Project/ELEMENTS/Richelet/Logo Richelet.jpg',
        getMediaPath: function getMediaPath() { return '/media/Logo Richelet.jpg'; }
    };
    const selectedBin = {
        type: 2,
        name: 'ELEMENTS',
        children: { numItems: 1, 0: binClip }
    };
    const sandbox = {
        $: { os: 'Macintosh', writeln: function writeln() {} },
        app: {
            project: {
                rootItem: {},
                getSelection: function getSelection() { return [directClip, selectedBin]; }
            }
        },
        JSON,
        ProjectItemType: { CLIP: 1, BIN: 2, FILE: 3 }
    };

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(hostPath), sandbox, { filename: hostPath });
        const selectedItems = JSON.parse(sandbox.getSelectedProjectItems());

        if (selectedItems.length !== 2 || selectedItems[0].binPath !== '' || selectedItems[1].binPath !== 'ELEMENTS/Richelet') {
            failures.push('Add to DB does not distinguish direct Premiere clips from selected bins.');
        }
    } catch (error) {
        failures.push(`Add to DB selection-structure validation failed: ${error.message}`);
    }
}

// Keep searchable file and folder tags wired into persistent settings and the context menu.
function validateTagAssignments() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const requiredMarkers = [
        'tagAssignments: []',
        'tagHistory: []',
        'function pdb_normalizeTags',
        'function pdb_normalizeTagAssignments',
        'function pdb_getTagsForFile',
        'pdb_getTagsForFile(file).some((tag) => tag.toLowerCase().includes(query))',
        'function pdb_openAssignTagsModal',
        'function pdb_saveTagAssignment',
        'function pdb_renderCurrentTagChips',
        'function pdb_removeTagFromInput',
        "document.getElementById('assignTagsCurrent').addEventListener('click'",
        "document.getElementById('contextAssignTags').addEventListener('click', pdb_openAssignTagsModal)",
        "document.getElementById('assignTagsRecent').addEventListener('click'"
    ];

    requiredMarkers.forEach((marker) => {
        if (!clientSource.includes(marker)) {
            failures.push(`Missing searchable tag integration: ${marker}`);
        }
    });
}

// Execute the panel tag helpers with a lightweight CEP shell to verify inheritance and normalization.
function validateTagAssignmentBehavior() {
    const clientPath = path.join(sourceRoot, 'client', 'js', 'main.js');
    const panelWindow = {};
    const sandbox = {
        window: panelWindow,
        document: {
            readyState: 'loading',
            getElementById: function getElementById() { return null; },
            addEventListener: function addEventListener() {}
        },
        console: {
            log: function log() {},
            warn: function warn() {},
            error: function error() {}
        },
        require,
        setTimeout: function setTimeout() { return 0; },
        clearTimeout: function clearTimeout() {},
        localStorage: {
            getItem: function getItem() { return null; },
            setItem: function setItem() {}
        },
        CSS: { escape: function escape(value) { return value; } },
        JSON,
        Map,
        Set,
        Date,
        Math,
        String,
        Number,
        Array,
        Object,
        RegExp,
        Error
    };
    panelWindow.window = panelWindow;

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(clientPath), sandbox, { filename: clientPath });
        const normalizedTags = sandbox.pdb_normalizeTags('Interview; #Outdoor, interview\nMusic');
        sandbox.settings = {
            tagAssignments: [
                { sourceType: 'folder', rootId: 'root-a', sourcePath: 'clips', tags: ['Outdoor', 'Music'] },
                { sourceType: 'folder', rootId: 'root-a', sourcePath: 'clips/sub', tags: ['Interview'] },
                { sourceType: 'file', rootId: 'root-a', sourcePath: '/media/clip.mov', tags: ['Featured', 'outdoor'] }
            ]
        };
        const resolvedTags = sandbox.pdb_getTagsForFile({
            rootId: 'root-a',
            path: '/media/clip.mov',
            folderPath: 'clips/sub'
        });

        if (normalizedTags.join(',') !== 'Interview,Outdoor,Music'
            || resolvedTags.join(',') !== 'Outdoor,Music,Interview,Featured') {
            failures.push('Tag normalization or folder inheritance did not return the expected searchable keywords.');
        }
    } catch (error) {
        failures.push(`Tag assignment behavior validation failed: ${error.message}`);
    }
}

// Verify label rules preserve Premiere indexes and the file-over-folder inheritance order.
function validateLabelAssignmentBehavior() {
    const clientPath = path.join(sourceRoot, 'client', 'js', 'main.js');
    const panelWindow = {};
    const sandbox = {
        window: panelWindow,
        document: {
            readyState: 'loading',
            getElementById: function getElementById() { return null; },
            addEventListener: function addEventListener() {}
        },
        console: { log: function log() {}, warn: function warn() {}, error: function error() {} },
        require,
        setTimeout: function setTimeout() { return 0; },
        clearTimeout: function clearTimeout() {},
        localStorage: { getItem: function getItem() { return null; }, setItem: function setItem() {} },
        CSS: { escape: function escape(value) { return value; } },
        JSON, Map, Set, Date, Math, String, Number, Array, Object, RegExp, Error
    };
    panelWindow.window = panelWindow;

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(clientPath), sandbox, { filename: clientPath });
        const translatedLabelKeys = [
            'modal.assignLabel',
            'modal.assignLabelFiles',
            'modal.assignLabelCurrent',
            'buttons.useInheritedLabel',
            'status.labelSaved',
            'context.assignLabel',
            'settings.showLabelSwatches'
        ];
        ['en', 'fr'].forEach((language) => {
            sandbox.currentLang = language;
            translatedLabelKeys.forEach((key) => {
                if (sandbox.t(key) === key) {
                    failures.push(`Missing ${language} label translation: ${key}`);
                }
            });
        });
        const defaultVisibilitySettings = sandbox.pdb_normalizeSettings({});
        const normalized = sandbox.pdb_normalizeLabelAssignments([
            { sourceType: 'folder', rootId: 'root-a', sourcePath: 'clips', labelColor: 5 },
            { sourceType: 'folder', rootId: 'root-a', sourcePath: 'clips/sub', labelColor: 9 },
            { sourceType: 'file', rootId: 'root-a', sourcePath: '/media/clip.mov', labelColor: 6 },
            { sourceType: 'file', rootId: 'root-a', sourcePath: '/media/invalid.mov', labelColor: 99 }
        ]);
        sandbox.settings = { labelAssignments: normalized, showLabelSwatches: false };
        const fileLabel = sandbox.pdb_getAssignedLabelColor({ rootId: 'root-a', path: '/media/clip.mov', folderPath: 'clips/sub' });
        const folderLabel = sandbox.pdb_getAssignedLabelColorForFolder('root-a', 'clips/sub/nested');
        const unassignedLabel = sandbox.pdb_getPremiereLabel(null);

        if (normalized.length !== 3 || fileLabel !== 6 || folderLabel !== 9
            || defaultVisibilitySettings.showLabelSwatches !== false
            || !sandbox.pdb_getPremiereLabel(5) || sandbox.pdb_getPremiereLabel(16) !== null || unassignedLabel !== null) {
            failures.push('Label assignment normalization or inheritance did not preserve Premiere label indexes.');
        }
    } catch (error) {
        failures.push(`Label assignment behavior validation failed: ${error.message}`);
    }
}

// Verify an unassigned label never becomes Premiere's label index 0 during import.
function validateUnassignedLabelDoesNotApply() {
    const hostPath = path.join(sourceRoot, 'host', 'index.jsx');
    const appliedLabels = [];
    const sandbox = {
        $: { os: 'Macintosh', writeln: function writeln() {} },
        app: { project: { rootItem: {} } },
        JSON,
        ProjectItemType: { BIN: 2 }
    };
    const projectItem = {
        setColorLabel: function setColorLabel(labelIndex) {
            appliedLabels.push(labelIndex);
            return 0;
        }
    };

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(hostPath), sandbox, { filename: hostPath });
        const result = sandbox.DataBase_applyProjectItemLabel(projectItem, null, 'unassigned media');

        if (result !== false || appliedLabels.length !== 0) {
            failures.push('An unassigned label was converted into a Premiere color label during import.');
        }
    } catch (error) {
        failures.push(`Unassigned label validation failed: ${error.message}`);
    }
}

// Keep label assignment controls connected to the import payload and Premiere host bridge.
function validateLabelAssignmentIntegration() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const hostSource = readText(path.join(sourceRoot, 'host', 'index.jsx'));
    const requiredClientMarkers = [
        'labelAssignments: []',
        'function pdb_normalizeLabelAssignments',
        'function pdb_getAssignedLabelColor',
        'function pdb_openAssignLabelModal',
        'function pdb_refreshPremiereLabelDefinitions',
        'function pdb_applyPremiereLabelDefinitions',
        'showLabelSwatches: false',
        "getElementById('showLabelSwatchesCheckbox')",
        'settings.showLabelSwatches === true',
        'labelColor: pdb_getAssignedLabelColor(file)',
        'binLabelColor: pdb_getAssignedLabelColorForFolder(file.rootId, file.folderPath || \'\')',
        "document.getElementById('contextAssignLabel').addEventListener('click', pdb_openAssignLabelModal)"
    ];

    requiredClientMarkers.forEach((marker) => {
        if (!clientSource.includes(marker)) {
            failures.push(`Missing label assignment integration: ${marker}`);
        }
    });

    if (!hostSource.includes('function DataBase_applyProjectItemLabel')
        || !hostSource.includes('projectItem.setColorLabel(Math.floor(numericLabelColor))')
        || !hostSource.includes('getOrCreateBin(file.binPath, file.binLabelColor)')
        || !hostSource.includes('function DataBase_getPremiereLabelDefinitions')
        || !hostSource.includes("BE.Prefs.LabelNames.' + labelIndex")
        || !hostSource.includes("BE.Prefs.LabelColors.' + labelIndex")) {
        failures.push('Premiere host label application is not connected to imported media and bins.');
    }
}

// Verify Premiere preference values produce the personalized names and CSS swatches used by the panel.
function validatePremiereLabelPreferenceReading() {
    const hostPath = path.join(sourceRoot, 'host', 'index.jsx');
    const preferences = {
        'BE.Prefs.LabelNames.0': 'Video',
        'BE.Prefs.LabelColors.0': '10657886',
        'BE.Prefs.LabelNames.1': 'Audio/Dialog',
        'BE.Prefs.LabelColors.1': '6769408'
    };
    const sandbox = {
        $: { os: 'Windows', writeln: function writeln() {} },
        app: {
            properties: {
                doesPropertyExist: function doesPropertyExist(propertyName) { return Object.prototype.hasOwnProperty.call(preferences, propertyName); },
                getProperty: function getProperty(propertyName) { return preferences[propertyName] || ''; }
            },
            project: { rootItem: {} }
        },
        JSON,
        ProjectItemType: { BIN: 2 }
    };

    for (let index = 2; index < 16; index += 1) {
        preferences[`BE.Prefs.LabelNames.${index}`] = `Label ${index}`;
        preferences[`BE.Prefs.LabelColors.${index}`] = '0';
    }

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(hostPath), sandbox, { filename: hostPath });
        const labels = JSON.parse(sandbox.DataBase_getPremiereLabelDefinitions()).labels;
        if (!labels || labels.length !== 16 || labels[0].name !== 'Video' || labels[0].color !== '#5ea0a2'
            || labels[1].name !== 'Audio/Dialog' || labels[1].color !== '#004b67') {
            failures.push('Premiere label preference reading did not convert BGR preferences to matching CSS RGB colors.');
        }
    } catch (error) {
        failures.push(`Premiere label preference validation failed: ${error.message}`);
    }
}

// Keep database scans safe for very large folders and filesystem link loops.
function validateScanOverflowProtection() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const fileOpsSource = readText(path.join(sourceRoot, 'client', 'js', 'fileOperations.js'));
    const requiredMarkers = [
        'function pdb_appendScanItems',
        'function pdb_getScanPathInfo',
        'function pdb_formatScanDiagnostics',
        'while (stack.length > 0)',
        'visitedRealPaths',
        'fs.lstatSync',
        'isSymbolicLink()',
        'diagnostics'
    ];

    requiredMarkers.forEach((marker) => {
        if (!clientSource.includes(marker) && !fileOpsSource.includes(marker)) {
            failures.push(`Missing scan overflow protection marker: ${marker}`);
        }
    });

    if (clientSource.includes('combinedResults.files.push(...') || clientSource.includes('combinedResults.folders.push(...')
        || fileOpsSource.includes('results.files.push(...') || fileOpsSource.includes('results.folders.push(...')) {
        failures.push('Database scan aggregation must not use spread push with large result arrays.');
    }
}

// Keep loaded WaveSurfer instances attached across refreshes so imports do not re-decode visible audio.
function validateWaveformReuse() {
    const clientSource = readText(path.join(sourceRoot, 'client', 'js', 'main.js'));
    const requiredMarkers = [
        'function pdb_reuseWaveformInstance',
        'function pdb_createWaveformInstance',
        'function pdb_bindWaveformEvents',
        'Waveform initialization complete: reused=',
        'ws.setOptions(pdb_getWaveformOptions(container, mode))',
        'pdb_reuseWaveformInstance(audioPath, wrapper)'
    ];

    requiredMarkers.forEach((marker) => {
        if (!clientSource.includes(marker)) {
            failures.push(`Missing waveform reuse marker: ${marker}`);
        }
    });

    if (clientSource.includes('recreate everything') || clientSource.includes('oldWs.destroy();')) {
        failures.push('Visible waveforms must be reused instead of destroyed during a normal render refresh.');
    }
}

// Verify timeline insertion creates tracks when every compatible interval is occupied.
function validateTimelineInsertion() {
    const hostPath = path.join(sourceRoot, 'host', 'index.jsx');
    const insertions = [];
    const addTrackCalls = [];

    function MockFile(uriPath) {
        this.exists = true;
        this.fsName = uriPath;
    }

    MockFile.encode = function encodeFilePath(filePath) {
        return filePath;
    };

    function createClip(start, end) {
        return {
            start: { seconds: start },
            end: { seconds: end }
        };
    }

    function createTrack(clips) {
        const collection = clips.slice();
        collection.numItems = collection.length;
        return {
            clips: collection,
            isLocked: function isLocked() {
                return false;
            }
        };
    }

    const videoTracks = [
        createTrack([createClip(9, 13)]),
        createTrack([createClip(9, 13)]),
        createTrack([createClip(9, 13)])
    ];
    videoTracks.numTracks = videoTracks.length;
    const audioTracks = [
        createTrack([createClip(9, 13)]),
        createTrack([createClip(9, 13)]),
        createTrack([createClip(9, 13)])
    ];
    audioTracks.numTracks = audioTracks.length;

    const sandbox = {
        $: {
            os: 'Macintosh',
            writeln: function writeln() {}
        },
        File: MockFile,
        app: {
            enableQE: function enableQE() {},
            project: {
                rootItem: {},
                activeSequence: {
                    videoTracks,
                    audioTracks,
                    getPlayerPosition: function getPlayerPosition() {
                        return { seconds: 10 };
                    },
                    overwriteClip: function overwriteClip(projectItem, startSeconds, videoTrackIndex, audioTrackIndex) {
                        insertions.push({ projectItem, startSeconds, videoTrackIndex, audioTrackIndex });
                        return true;
                    }
                }
            }
        },
        qe: {
            project: {
                getActiveSequence: function getActiveSequence() {
                    return {
                        addTracks: function addTracks(videoTrackCount, afterVideoTrackIndex, audioTrackCount, audioTrackType, afterAudioTrackIndex) {
                            addTrackCalls.push([
                                videoTrackCount,
                                afterVideoTrackIndex,
                                audioTrackCount,
                                audioTrackType,
                                afterAudioTrackIndex
                            ]);
                            if (videoTrackCount > 0) {
                                videoTracks.push(createTrack([]));
                                videoTracks.numTracks = videoTracks.length;
                            }
                            if (audioTrackCount > 0) {
                                audioTracks.push(createTrack([]));
                                audioTracks.numTracks = audioTracks.length;
                            }
                        }
                    };
                }
            }
        },
        JSON,
        ProjectItemType: {
            BIN: 2
        }
    };

    const projectItem = {
        getInPoint: function getInPoint() {
            return { seconds: 0 };
        },
        getOutPoint: function getOutPoint() {
            return { seconds: 2 };
        }
    };

    try {
        vm.createContext(sandbox);
        vm.runInContext(readText(hostPath), sandbox, { filename: hostPath });

        const result = sandbox.DataBase_addProjectItemToTimeline(projectItem, 'video');
        const insertion = insertions[0];
        const addTrackCall = addTrackCalls[0];

        if (!result.added || !result.createdTrack || result.videoTrack !== 3 || result.audioTrack !== 3
            || !insertion || insertion.videoTrackIndex !== 3 || insertion.audioTrackIndex !== 3
            || !addTrackCall || addTrackCall.join(',') !== '1,3,1,1,3') {
            failures.push('Timeline insertion did not append and use V4/A4 without shifting existing tracks.');
        }
    } catch (error) {
        failures.push(`Timeline insertion validation failed: ${error.message}`);
    }
}

// Keep the debug panel inside the flex layout so it never covers interface controls.
function validateDebugPanelLayout() {
    const styles = readText(path.join(sourceRoot, 'client', 'css', 'style.css'));
    const debugPanelBlock = styles.match(/\.debug-panel\s*\{([\s\S]*?)\}/);

    if (!debugPanelBlock
        || !debugPanelBlock[1].includes('position: static')
        || !debugPanelBlock[1].includes('flex: 0 0 auto')) {
        failures.push('Debug panel must remain in the normal flex layout.');
    }
}

// Run all local validations and exit with a CI-friendly status code.
filesToParse.forEach(validateScriptSyntax);
validateVersionConsistency();
validateMacInstallerLineEndings();
validateHtmlHooks();
validatePlaybackVolumeControl();
validatePercentPathImport();
validateImportBridgeRecovery();
validateImportFolderAssignments();
validateAddToDatabaseCurrentFolder();
validateAddToDatabaseSelectionStructure();
validateTagAssignments();
validateTagAssignmentBehavior();
validateLabelAssignmentBehavior();
validateLabelAssignmentIntegration();
validateUnassignedLabelDoesNotApply();
validatePremiereLabelPreferenceReading();
validateScanOverflowProtection();
validateWaveformReuse();
validateTimelineInsertion();
validateDebugPanelLayout();

if (failures.length > 0) {
    console.error('PDB validation failed:');
    failures.forEach((failure) => console.error(`- ${failure}`));
    process.exit(1);
}

console.log('PDB validation passed.');
