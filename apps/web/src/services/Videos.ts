import { VIDEO_CONTENT_TYPE, videoUploadUrl, type Id, type VideoUpload } from '@orc/contracts';
import { HttpClient, type UploadOptions } from 'utils/http';

export class VideosService extends HttpClient {
  /** The file as it is. The message or task that it goes with is sent afterwards. */
  upload(projectId: Id, file: Blob, options: UploadOptions): Promise<VideoUpload> {
    return this.sendFile<VideoUpload>(videoUploadUrl(projectId), file, VIDEO_CONTENT_TYPE, options);
  }

  /** Forgets one that was not sent after all. One that was sent stays. */
  async discard(projectId: Id, videoId: Id): Promise<void> {
    await this.call('discardVideo', { params: { id: projectId, videoId } });
  }
}
