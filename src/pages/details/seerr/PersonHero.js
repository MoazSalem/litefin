import { showBiography, updateBiographyFocus } from '../person/PersonBiography.js';
import { i18n } from '../../../utils/i18n.js';
import { tmdbUrl } from '../../../api/seerrNormalize.js';
import DescriptionModal from '../../../components/DescriptionModal.js';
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

        // Set person full name header
        const nameEl = this.$('#person-name');
        if (nameEl) nameEl.textContent = p.name || p.Name || '';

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

        // Build metadata parts: Born, Died, Place of Birth, Known For
        const metaEl = this.$('#person-meta');
        if (metaEl) {
            const parts = [];

            const bday = p.birthday || p.Birthday;
            if (bday) {
                try {
                    const born = new Date(bday).getFullYear();
                    if (!isNaN(born)) {
                        parts.push(i18n.t('BirthDateValue', [born]) || `Born ${born}`);
                    }
                } catch (e) {}
            }

            const dday = p.deathday || p.Deathday;
            if (dday) {
                try {
                    const died = new Date(dday).getFullYear();
                    if (!isNaN(died)) {
                        parts.push(i18n.t('DeathDateValue', [died]) || `Died ${died}`);
                    }
                } catch (e) {}
            }

            const pob = p.placeOfBirth || p.place_of_birth || p.PlaceOfBirth;
            if (pob) {
                parts.push(pob);
            }

            const kfd = p.knownForDepartment || p.known_for_department || p.KnownForDepartment;
            if (kfd) {
                parts.push(kfd);
            }

            metaEl.textContent = parts.join(' • ');
        }

        showBiography(this, p.biography || p.Biography || p.overview || p.Overview || '');
    },

    /**
     * Checks if the biography text exceeds the line-clamp boundary and reveals modal trigger.
     */
    _checkOverviewTruncation() {
        updateBiographyFocus(this, 'person-tab-switcher', () => {
            if (!this._person) return;
            DescriptionModal.show(
                {
                    title: this._person.name || this._person.Name,
                    overview:
                        this._person.biography ||
                        this._person.Biography ||
                        this._person.overview ||
                        this._person.Overview
                },
                this
            );
        });
    }
};
