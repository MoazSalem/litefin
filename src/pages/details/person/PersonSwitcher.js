export function bindPersonSwitcher(page, renderWorks, acceptEnterKey) {
    const switcher = page.$('#person-tab-switcher');
    if (!switcher) return;

    const buttons = switcher.querySelectorAll('.person-tab-btn');
    buttons.forEach((btn) => {
        const filterType = btn.dataset.filter;

        // Handle selection event for both click and keydown
        const handleSwitch = (e) => {
            e.preventDefault();
            e.stopPropagation();

            if (page._selectedFilter === filterType) return;
            page._selectedFilter = filterType;

            // Update active highlight on buttons with spring-like transition
            buttons.forEach((b) => {
                b.classList.toggle('active', b.dataset.filter === filterType);
            });

            // Re-render works with active filter applied
            renderWorks();
        };

        btn.onclick = handleSwitch;
        btn.onkeydown = (e) => {
            if (e.keyCode === 13 || (acceptEnterKey && e.key === 'Enter')) {
                handleSwitch(e);
            }
        };
    });
}
