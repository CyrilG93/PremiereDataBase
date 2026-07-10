// File operations using Node.js
// This module handles file system operations for the Data Base extension

var fs = require('fs');
var path = require('path');

// Platform detection
var IS_WINDOWS = process.platform === 'win32';
var IS_MAC = process.platform === 'darwin';

// Supported file extensions by type
var FILE_TYPES = {
    video: ['.mp4', '.mov', '.avi', '.mkv', '.wmv', '.flv', '.webm', '.m4v', '.mpeg', '.mpg', '.3gp', '.mxf', '.r3d', '.braw', '.prores'],
    audio: ['.mp3', '.wav', '.aiff', '.aif', '.m4a', '.aac', '.ogg', '.flac', '.wma', '.opus'],
    image: ['.jpg', '.jpeg', '.png', '.gif', '.tiff', '.tif', '.psd', '.ai', '.eps', '.bmp', '.webp', '.svg', '.raw', '.cr2', '.nef', '.arw']
};

// Normalize path for current platform
function normalizePathForPlatform(filePath) {
    if (!filePath) return '';
    return path.normalize(filePath);
}

// Convert path to use forward slashes (for cross-platform consistency)
function toForwardSlashes(filePath) {
    if (!filePath) return '';
    return filePath.replace(/\\/g, '/');
}

// Get file extension (lowercase)
function getExtension(filePath) {
    return path.extname(filePath).toLowerCase();
}

// Determine file type based on extension
function getFileType(filePath) {
    const ext = getExtension(filePath);

    if (FILE_TYPES.video.includes(ext)) return 'video';
    if (FILE_TYPES.audio.includes(ext)) return 'audio';
    if (FILE_TYPES.image.includes(ext)) return 'image';
    return 'other';
}

// Check if file exists
function fileExists(filePath) {
    try {
        return fs.existsSync(filePath);
    } catch (e) {
        return false;
    }
}

// Check if path is a directory
function isDirectory(filePath) {
    try {
        return fs.statSync(filePath).isDirectory();
    } catch (e) {
        return false;
    }
}

// Create directory recursively
function createDirectory(dirPath) {
    try {
        if (!fs.existsSync(dirPath)) {
            fs.mkdirSync(dirPath, { recursive: true });
        }
        return { success: true };
    } catch (e) {
        console.error('Error creating directory:', e);
        return { success: false, error: e.message };
    }
}

// Delete file or folder
function deletePath(targetPath) {
    try {
        const stats = fs.statSync(targetPath);
        if (stats.isDirectory()) {
            fs.rmSync(targetPath, { recursive: true, force: true });
        } else {
            fs.unlinkSync(targetPath);
        }
        return { success: true };
    } catch (e) {
        console.error('Error deleting path:', e);
        return { success: false, error: e.message };
    }
}

// Move/rename file or folder
function movePath(sourcePath, destPath) {
    try {
        // Create destination directory if needed
        const destDir = path.dirname(destPath);
        if (!fs.existsSync(destDir)) {
            fs.mkdirSync(destDir, { recursive: true });
        }
        fs.renameSync(sourcePath, destPath);
        return { success: true };
    } catch (e) {
        console.error('Error moving path:', e);
        return { success: false, error: e.message };
    }
}

// Copy file
function copyFile(source, destination) {
    return new Promise((resolve, reject) => {
        try {
            const normalizedSource = normalizePathForPlatform(source);
            const normalizedDest = normalizePathForPlatform(destination);

            // Check if source exists
            if (!fileExists(normalizedSource)) {
                reject(new Error('Source file does not exist: ' + normalizedSource));
                return;
            }

            // Check if destination already exists
            if (fileExists(normalizedDest)) {
                resolve({ skipped: true, reason: 'File already exists' });
                return;
            }

            // Create destination directory
            const destDir = path.dirname(normalizedDest);
            const dirResult = createDirectory(destDir);
            if (!dirResult.success) {
                reject(new Error('Failed to create destination directory'));
                return;
            }

            // Copy file synchronously
            fs.copyFileSync(normalizedSource, normalizedDest);
            resolve({ success: true });

        } catch (e) {
            reject(e);
        }
    });
}

// Copy multiple files with progress callback
async function copyFiles(fileList, progressCallback) {
    const results = [];
    const total = fileList.length;

    for (let i = 0; i < fileList.length; i++) {
        const file = fileList[i];

        try {
            const result = await copyFile(file.source, file.destination);

            results.push({
                name: file.name,
                success: true,
                skipped: result.skipped || false,
                reason: result.reason || null
            });

        } catch (e) {
            results.push({
                name: file.name,
                success: false,
                error: e.message
            });
        }

        // Call progress callback
        if (progressCallback) {
            progressCallback({
                current: i + 1,
                total: total,
                percent: Math.round(((i + 1) / total) * 100)
            });
        }
    }

    return results;
}

// Resolve a stable filesystem identity so junctions and symlinks cannot create scan loops.
function getRealScanPath(scanPath) {
    try {
        return fs.realpathSync.native ? fs.realpathSync.native(scanPath) : fs.realpathSync(scanPath);
    } catch (e) {
        return path.resolve(scanPath);
    }
}

// Scan database folder iteratively so large databases cannot overflow the JavaScript call stack.
function scanDatabase(rootPath, options = {}) {
    const {
        bannedExtensions = [],
        excludedFolderNames = ['.git', 'node_modules', '__MACOSX', '.DS_Store'],
        rootId = '',
        rootName = '',
        currentPath = ''
    } = options;

    const normalizedRootPath = toForwardSlashes(rootPath);
    const results = {
        files: [],
        folders: [],
        diagnostics: {
            rootPath: normalizedRootPath,
            rootId: rootId,
            rootName: rootName,
            directoriesVisited: 0,
            filesMatched: 0,
            foldersFound: 0,
            skippedHiddenOrExcluded: 0,
            skippedLinks: 0,
            skippedCycles: 0,
            itemErrors: 0,
            directoryErrors: 0,
            maxDepth: 0
        }
    };
    const visitedRealPaths = new Set();
    const stack = [{
        fullPath: currentPath ? path.join(rootPath, currentPath) : rootPath,
        relativePath: currentPath || '',
        depth: currentPath ? toForwardSlashes(currentPath).split('/').filter(Boolean).length : 0
    }];

    while (stack.length > 0) {
        const directory = stack.pop();
        const directoryPath = directory.fullPath;
        const directoryRelativePath = directory.relativePath;
        const directoryDepth = directory.depth;

        try {
            if (!fs.existsSync(directoryPath)) {
                console.warn('Scan skipped missing directory:', directoryPath);
                results.diagnostics.directoryErrors += 1;
                continue;
            }

            const realDirectoryPath = getRealScanPath(directoryPath);
            if (visitedRealPaths.has(realDirectoryPath)) {
                console.warn('Scan skipped repeated directory target:', directoryPath, '->', realDirectoryPath);
                results.diagnostics.skippedCycles += 1;
                continue;
            }

            visitedRealPaths.add(realDirectoryPath);
            results.diagnostics.directoriesVisited += 1;
            results.diagnostics.maxDepth = Math.max(results.diagnostics.maxDepth, directoryDepth);

            const items = fs.readdirSync(directoryPath);

            for (const item of items) {
                // Skip hidden files and user-excluded folder names before touching deeper paths.
                if (item.startsWith('.') || excludedFolderNames.includes(item)) {
                    results.diagnostics.skippedHiddenOrExcluded += 1;
                    continue;
                }

                const itemPath = path.join(directoryPath, item);
                const relativePath = directoryRelativePath ? path.join(directoryRelativePath, item) : item;

                try {
                    const linkStats = fs.lstatSync(itemPath);
                    if (linkStats.isSymbolicLink()) {
                        console.warn('Scan skipped symbolic link or junction:', itemPath);
                        results.diagnostics.skippedLinks += 1;
                        continue;
                    }

                    const stats = fs.statSync(itemPath);

                    if (stats.isDirectory()) {
                        const folderRecord = {
                            name: item,
                            path: toForwardSlashes(itemPath),
                            relativePath: toForwardSlashes(relativePath),
                            rootId: rootId,
                            rootName: rootName,
                            rootPath: normalizedRootPath
                        };

                        results.folders.push(folderRecord);
                        results.diagnostics.foldersFound += 1;

                        // Queue the child directory instead of recursing into it immediately.
                        stack.push({
                            fullPath: itemPath,
                            relativePath: relativePath,
                            depth: directoryDepth + 1
                        });

                    } else if (stats.isFile()) {
                        const ext = getExtension(item);

                        // Skip banned extensions while still counting the directory as scanned.
                        if (bannedExtensions.includes(ext)) {
                            continue;
                        }

                        const fileType = getFileType(item);

                        // Only include media files in the visible database results.
                        if (fileType !== 'other') {
                            results.files.push({
                                name: item,
                                path: toForwardSlashes(itemPath),
                                relativePath: toForwardSlashes(relativePath),
                                folderPath: toForwardSlashes(directoryRelativePath),
                                rootId: rootId,
                                rootName: rootName,
                                rootPath: normalizedRootPath,
                                type: fileType,
                                size: stats.size,
                                modified: stats.mtime.getTime()
                            });
                            results.diagnostics.filesMatched += 1;
                        }
                    }
                } catch (itemError) {
                    // Keep scanning after permission errors, broken files, or transient filesystem issues.
                    results.diagnostics.itemErrors += 1;
                    console.warn('Error accessing item:', itemPath, itemError.message);
                }
            }
        } catch (e) {
            // Keep the rest of the database usable even if one directory cannot be read.
            results.diagnostics.directoryErrors += 1;
            console.error('Error scanning directory:', directoryPath, e.message);
        }
    }

    return results;
}

// Get file size formatted
function formatFileSize(bytes) {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
}

// Get file info
function getFileInfo(filePath) {
    try {
        const stats = fs.statSync(filePath);
        return {
            exists: true,
            size: stats.size,
            formattedSize: formatFileSize(stats.size),
            modified: stats.mtime,
            isDirectory: stats.isDirectory()
        };
    } catch (e) {
        return { exists: false };
    }
}

// Open folder in system file explorer
function openInExplorer(folderPath) {
    const { exec } = require('child_process');

    const normalizedPath = path.normalize(folderPath); // Handles / vs \ for OS

    if (IS_MAC) {
        exec(`open "${normalizedPath}"`);
    } else if (IS_WINDOWS) {
        // Enforce double quotes and backslashes for Windows
        exec(`explorer "${normalizedPath}"`);
    }
}

// Export functions
if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
        IS_WINDOWS,
        IS_MAC,
        FILE_TYPES,
        normalizePathForPlatform,
        toForwardSlashes,
        getExtension,
        getFileType,
        fileExists,
        isDirectory,
        createDirectory,
        deletePath,
        movePath,
        copyFile,
        copyFiles,
        scanDatabase,
        formatFileSize,
        getFileInfo,
        openInExplorer
    };
}
