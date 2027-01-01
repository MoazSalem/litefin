import { renderPersonHeader } from '../person/PersonHeader.js';
import { showBiography } from '../person/PersonBiography.js';
import { tmdbUrl } from '../../../api/seerrNormalize.js';
import BackdropManager from '../../../utils/BackdropManager.js';
import CardRenderer from '../../../utils/CardRenderer.js';

export const PersonHero = {
    /**
     * Applies a high-resolution backdrop from the person's most popular title.
     */
    _setSmartBackdrop() {
        const backdropEl = this.$('#person-backdrop');
        if (!backdropEl) return;

        // Find the first valid backdrop from popular filmography
        const firstWithBackdrop = [...this._allCast, ...this._allCrew].find(
            (c) => c && (c.backdropPath || c.backdrop_path)
        );

        const backdropPath = firstWithBackdrop
            ? firstWithBackdrop.backdropPath || firstWithBackdrop.backdrop_path
            : null;

        // _person._imageUrl is already routed through the image proxy by seerrClient
        const backdropUrl = backdropPath ? tmdbUrl('w1280', backdropPath) : this._person?._imageUrl || '';

        if (backdropUrl) {
            BackdropManager.applyBackdrop(backdropEl, backdropUrl, '');
        }
    },

    /**
     * Populates name, dates, place of birth, biography, and profile poster.
     */
    _renderPersonInfo() {
        const p = this._person;
        if (!p) return;

        renderPersonHeader(this, {
            name: p.name || p.Name,
            birth: p.birthday || p.Birthday,
            death: p.deathday || p.Deathday,
            place: p.placeOfBirth || p.place_of_birth || p.PlaceOfBirth,
            department: p.knownForDepartment || p.known_for_department || p.KnownForDepartment
        });

        // Render profile poster image
        const posterContainer = this.$('#person-poster');
        if (posterContainer) {
            posterContainer.classList.remove('square');
            const fallbackHtml = CardRenderer.getFallbackHtml({ Name: p.name || p.Name, Type: 'Person' }, false);

            const profile = p.profilePath || p.profile_path || p.ProfilePath;
            if (profile) {
                const posterUrl = tmdbUrl('w500', profile);
                posterContainer.innerHTML = '';

                const img = new Image();
                img.onload = () => {
                    img.classList.add('loaded');
                };
                img.onerror = () => {
                    img.style.display = 'none';
                    posterContainer.insertAdjacentHTML('afterbegin', fallbackHtml);
                };
                img.src = posterUrl;
                img.alt = p.name || p.Name || '';
                posterContainer.appendChild(img);
            } else {
                posterContainer.innerHTML = fallbackHtml;
            }
        }

        showBiography(this, {
            describe: (person) => ({
                title: person.name || person.Name,
                overview: person.biography || person.Biography || person.overview || person.Overview
            }),
            nextSection: 'person-tab-switcher'
        });
    }
};
