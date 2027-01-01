// Which of the file service's tools a chat without a computer has: read by the
// Worker, which offers only those, and by the desktop service, which runs no
// others for a chat in Chat mode.

/** Over files and the web, everywhere. */
export const FILE_TOOLS: readonly string[] = [
  'list_files', 'find_files', 'read_file', 'read_many', 'write_file', 'edit_file', 'edit_many', 'edit_lines', 'grep', 'file_info', 'create_dir', 'move_file', 'delete_file',
  'diff_files', 'json_query', 'code_outline', 'fetch_url', 'http_request', 'download_file', 'web_search',
  'artifact_create', 'artifact_update', 'artifact_read', 'artifact_list', 'artifact_delete',
]
/** Over pictures, where the computer's own programs can do it. */
export const PICTURE_TOOLS: readonly string[] = ['image_info', 'image_crop', 'image_ocr', 'image_bbox']
