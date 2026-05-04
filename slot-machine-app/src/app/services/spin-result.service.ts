import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, of } from 'rxjs';
import { catchError, map } from 'rxjs/operators';

export interface CheckWinRequest {
  reelStops: string[];
  expectationText: string;
  betAmount: number;
}

export interface CheckWinResponse {
  prompt: string;
  imageUrl?: string;
  imageBase64?: string;
  imageMimeType?: string;
  userImageUrl?: string;
  userImageBase64?: string;
  userImageMimeType?: string;
  similarityScore: number;
  similarities: string[];
  winAmount: number;
  billingLimitReached?: boolean;
  /** Reason the user image was not returned (e.g. no description, API error). */
  userImageError?: string;
}

const API_BASE = '/api';

@Injectable({
  providedIn: 'root',
})
export class SpinResultService {
  constructor(private http: HttpClient) {}

  checkWin(req: CheckWinRequest): Observable<CheckWinResponse> {
    return this.http
      .post<CheckWinResponse>(`${API_BASE}/check-win`, req)
      .pipe(
        catchError(() =>
          of({
            prompt: '',
            similarityScore: 0,
            similarities: [],
            winAmount: 0,
          } as CheckWinResponse)
        )
      );
  }
}
