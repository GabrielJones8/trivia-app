(() => {
    const API_URL = "https://opentdb.com/api.php";
    const CATEGORY_API_URL = "https://opentdb.com/api_category.php";
    const STATS_KEY = "trivia-quest.stats.v1";
    const ACTIVE_GAME_KEY = "trivia-quest.active-game.v1";
    const THEME_KEY = "trivia-quest.theme.v1";
    const API_REQUEST_INTERVAL_MS = 5000;
    const API_ERRORS = {
        1: "There aren't enough questions available right now.",
        2: "The trivia request was not accepted.",
        3: "The trivia service could not find a session.",
        4: "The trivia session has run out of questions.",
        5: "The trivia service is busy. Wait a few seconds and try again."
    };
    let triviaRequestQueue = Promise.resolve();
    let lastTriviaRequestAt = 0;

    function requestTrivia(query, isCurrent) {
        const request = triviaRequestQueue.then(async () => {
            const waitTime = Math.max(
                0,
                API_REQUEST_INTERVAL_MS - (Date.now() - lastTriviaRequestAt)
            );
            if (waitTime > 0) {
                await new Promise((resolve) => window.setTimeout(resolve, waitTime));
            }
            if (isCurrent && !isCurrent()) {
                return null;
            }

            lastTriviaRequestAt = Date.now();
            return fetch(`${API_URL}?${query.toString()}`);
        });
        triviaRequestQueue = request.then(() => undefined, () => undefined);
        return request;
    }

    function getApiError(responseCode) {
        return API_ERRORS[responseCode] || "The trivia service returned an unexpected response.";
    }

    function decodeHtml(value) {
        const documentFromText = new DOMParser().parseFromString(value, "text/html");
        return documentFromText.body.textContent || "";
    }

    function createGameId() {
        if (window.crypto && typeof window.crypto.randomUUID === "function") {
            return window.crypto.randomUUID();
        }
        return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    }

    function readStats() {
        const saved = window.localStorage.getItem(STATS_KEY);
        if (saved === null) {
            return [];
        }

        const games = JSON.parse(saved);
        if (!Array.isArray(games) || games.some((game) => (
            !game
            || typeof game.id !== "string"
            || !Number.isInteger(game.score)
            || !Number.isInteger(game.total)
            || game.total < 1
            || game.score < 0
            || game.score > game.total
            || typeof game.completedAt !== "string"
        ))) {
            throw new Error("Saved stats are invalid. Clear the browser's Trivia Quest history to start fresh.");
        }
        return games;
    }

    function showNotice(element, message, isError) {
        element.textContent = message;
        element.classList.toggle("notice-error", isError);
        element.hidden = false;
    }

    function initThemeToggle() {
        const toggle = document.getElementById("theme-toggle");
        const root = document.documentElement;
        let theme = "dark";

        try {
            const savedTheme = window.localStorage.getItem(THEME_KEY);
            if (savedTheme === "light" || savedTheme === "dark") {
                theme = savedTheme;
            }
        } catch (error) {
            console.error("Could not load the saved theme preference.", error);
        }

        function applyTheme(nextTheme, savePreference) {
            root.dataset.theme = nextTheme;
            const lightTheme = nextTheme === "light";
            toggle.textContent = lightTheme ? "Dark" : "Light";
            toggle.setAttribute("aria-label", `Switch to ${lightTheme ? "dark" : "light"} theme`);
            toggle.setAttribute("aria-pressed", String(lightTheme));

            if (savePreference) {
                try {
                    window.localStorage.setItem(THEME_KEY, nextTheme);
                } catch (error) {
                    console.error("Could not save the theme preference.", error);
                    const notice = document.getElementById("setup-message")
                        || document.getElementById("stats-error");
                    if (notice) {
                        showNotice(
                            notice,
                            "Your theme changed, but the preference could not be saved in this browser.",
                            true
                        );
                    }
                }
            }
        }

        toggle.addEventListener("click", () => {
            applyTheme(root.dataset.theme === "light" ? "dark" : "light", true);
        });
        applyTheme(theme, false);
    }

    async function loadCategories() {
        const categorySelect = document.getElementById("category");
        const startButton = document.getElementById("start-button");
        const message = document.getElementById("setup-message");
        const selectedCategory = document.getElementById("selected-category");
        showNotice(message, "Loading categories from Open Trivia Database…", false);

        try {
            const response = await fetch(CATEGORY_API_URL);
            if (!response.ok) {
                throw new Error(`The category service returned HTTP ${response.status}.`);
            }

            const payload = await response.json();
            if (
                !Array.isArray(payload.trivia_categories)
                || payload.trivia_categories.length === 0
                || payload.trivia_categories.some((category) => (
                    !category
                    || !Number.isInteger(category.id)
                    || typeof category.name !== "string"
                ))
            ) {
                throw new Error("The category service returned an invalid category list.");
            }

            const options = payload.trivia_categories
                .slice()
                .sort((first, second) => first.name.localeCompare(second.name))
                .map((category) => {
                    const option = document.createElement("option");
                    option.value = String(category.id);
                    option.textContent = decodeHtml(category.name);
                    return option;
                });
            categorySelect.replaceChildren(...options);
            if (options.some((option) => option.value === "9")) {
                categorySelect.value = "9";
            }
            categorySelect.disabled = false;
            startButton.disabled = false;
            selectedCategory.textContent = categorySelect.options[categorySelect.selectedIndex].text;
            message.hidden = true;
        } catch (error) {
            const reason = error instanceof Error ? error.message : "Please try again.";
            showNotice(message, `Couldn't load categories. ${reason}`, true);
        }
    }

    async function startGame(event) {
        event.preventDefault();

        const button = document.getElementById("start-button");
        const message = document.getElementById("setup-message");
        const category = document.getElementById("category");
        const questionCount = document.getElementById("question-count");
        const difficulty = document.getElementById("difficulty");
        const questionType = document.getElementById("question-type");
        const originalLabel = button.textContent.trim();
        button.disabled = true;
        button.textContent = "Loading questions…";
        message.hidden = true;
        message.classList.remove("notice-error");
        showNotice(message, "Connecting to Open Trivia Database…", false);

        try {
            const query = new URLSearchParams({
                amount: questionCount.value,
                category: category.value,
                difficulty: difficulty.value
            });
            if (questionType.value) {
                query.set("type", questionType.value);
            }
            const response = await requestTrivia(query);
            if (!response.ok) {
                throw new Error(`The trivia service returned HTTP ${response.status}.`);
            }

            const payload = await response.json();
            if (payload.response_code !== 0) {
                throw new Error(getApiError(payload.response_code));
            }
            if (!Array.isArray(payload.results) || payload.results.length !== Number(questionCount.value)) {
                throw new Error("The trivia service returned an unexpected number of questions.");
            }

            const questions = payload.results.map((item) => {
                if (
                    typeof item.question !== "string"
                    || typeof item.correct_answer !== "string"
                    || !Array.isArray(item.incorrect_answers)
                    || item.incorrect_answers.some((answer) => typeof answer !== "string")
                ) {
                    throw new Error("The trivia service returned a question in an unsupported format.");
                }
                const correctAnswer = decodeHtml(item.correct_answer);
                const answerOptions = item.incorrect_answers
                    .map(decodeHtml)
                    .concat(correctAnswer);
                for (let index = answerOptions.length - 1; index > 0; index -= 1) {
                    const swapIndex = Math.floor(Math.random() * (index + 1));
                    [answerOptions[index], answerOptions[swapIndex]] =
                        [answerOptions[swapIndex], answerOptions[index]];
                }
                return {
                    question: decodeHtml(item.question),
                    correctAnswer,
                    answerOptions,
                    category: decodeHtml(item.category || "General Knowledge"),
                    difficulty: item.difficulty || difficulty.value
                };
            });

            const game = {
                id: createGameId(),
                questions,
                currentIndex: 0,
                answers: [],
                startedAt: Date.now()
            };
            window.sessionStorage.setItem(ACTIVE_GAME_KEY, JSON.stringify(game));
            window.location.href = "trivia.html";
        } catch (error) {
            const reason = error instanceof Error ? error.message : "Please try again.";
            showNotice(message, `Couldn't start the quiz. ${reason}`, true);
            button.disabled = false;
            button.textContent = originalLabel;
        }
    }

    function readActiveGame() {
        const saved = window.sessionStorage.getItem(ACTIVE_GAME_KEY);
        if (saved === null) {
            return null;
        }

        const game = JSON.parse(saved);
        const valid = game
            && typeof game.id === "string"
            && Array.isArray(game.questions)
            && game.questions.length > 0
            && Array.isArray(game.answers)
            && Number.isInteger(game.currentIndex)
            && game.currentIndex >= 0
            && game.currentIndex < game.questions.length
            && game.answers.length <= game.currentIndex + 1
            && game.questions.every((question) => (
                question
                && typeof question.question === "string"
                && typeof question.correctAnswer === "string"
                && (
                    question.answerOptions === undefined
                    || (
                        Array.isArray(question.answerOptions)
                        && question.answerOptions.length >= 2
                        && question.answerOptions.every((answer) => typeof answer === "string")
                        && question.answerOptions.includes(question.correctAnswer)
                    )
                )
            ));

        if (!valid) {
            throw new Error("The saved game could not be loaded. Start a new quiz.");
        }
        return game;
    }

    function initGame() {
        const loading = document.getElementById("quiz-loading");
        const errorPanel = document.getElementById("quiz-error");
        const errorMessage = document.getElementById("quiz-error-message");
        const content = document.getElementById("quiz-content");
        const answerOptions = document.getElementById("answer-options");
        const nextButton = document.getElementById("next-question");
        const feedback = document.getElementById("answer-feedback");
        const questionHeading = document.getElementById("question-text");
        let game;

        try {
            game = readActiveGame();
        } catch (error) {
            loading.hidden = true;
            errorMessage.textContent = error instanceof Error ? error.message : "Start a new quiz.";
            errorPanel.hidden = false;
            return;
        }

        if (!game) {
            window.location.replace("index.html");
            return;
        }

        function showGameError(error) {
            loading.hidden = true;
            content.hidden = true;
            errorMessage.textContent = error instanceof Error ? error.message : "Please start a new quiz.";
            errorPanel.hidden = false;
        }

        function persistGame(updatedGame) {
            window.sessionStorage.setItem(ACTIVE_GAME_KEY, JSON.stringify(updatedGame));
        }

        function renderQuestion(moveFocus) {
            const question = game.questions[game.currentIndex];
            const savedAnswer = game.answers[game.currentIndex];
            const answeredCount = game.answers.length;
            const percent = Math.round((answeredCount / game.questions.length) * 100);

            document.getElementById("question-count").textContent =
                `Question ${game.currentIndex + 1} of ${game.questions.length}`;
            document.getElementById("progress-percent").textContent = `${percent}%`;
            document.getElementById("question-progress").setAttribute("aria-valuemax", String(game.questions.length));
            document.getElementById("question-progress").setAttribute("aria-valuenow", String(answeredCount));
            document.getElementById("progress-fill").style.width = `${percent}%`;
            document.getElementById("current-score").textContent = String(
                game.answers.filter((answer) => answer && answer.isCorrect).length
            );
            document.getElementById("question-category").textContent = question.category;
            document.getElementById("question-difficulty").textContent = question.difficulty;
            questionHeading.textContent = question.question;
            answerOptions.replaceChildren();
            feedback.hidden = !savedAnswer;
            nextButton.hidden = !savedAnswer;

            (question.answerOptions || ["True", "False"]).forEach((answer) => {
                const button = document.createElement("button");
                button.type = "button";
                button.className = "answer-button";
                button.dataset.answer = answer;
                button.textContent = answer;
                button.disabled = Boolean(savedAnswer);
                button.setAttribute("aria-pressed", String(Boolean(savedAnswer && savedAnswer.answer === answer)));
                if (savedAnswer && answer === question.correctAnswer) {
                    button.classList.add("is-correct");
                } else if (savedAnswer && savedAnswer.answer === answer) {
                    button.classList.add("is-incorrect");
                }
                answerOptions.append(button);
            });

            if (savedAnswer) {
                feedback.classList.toggle("correct", savedAnswer.isCorrect);
                feedback.classList.toggle("incorrect", !savedAnswer.isCorrect);
                feedback.textContent = savedAnswer.isCorrect
                    ? "That's right! Nice one."
                    : `Not quite. The correct answer is ${question.correctAnswer}.`;
                nextButton.textContent = game.currentIndex === game.questions.length - 1
                    ? "View your stats"
                    : "Next question →";
            }

            loading.hidden = true;
            errorPanel.hidden = true;
            content.hidden = false;
            if (moveFocus) {
                questionHeading.focus();
            }
        }

        function finishGame() {
            try {
                const games = readStats();
                if (!games.some((record) => record.id === game.id)) {
                    const score = game.answers.filter((answer) => answer && answer.isCorrect).length;
                    games.unshift({
                        id: game.id,
                        score,
                        total: game.questions.length,
                        completedAt: new Date().toISOString(),
                        durationSeconds: Math.max(0, Math.round((Date.now() - game.startedAt) / 1000))
                    });
                    window.localStorage.setItem(STATS_KEY, JSON.stringify(games));
                }
                window.location.href = "scoreboard.html";
            } catch (error) {
                feedback.classList.remove("correct");
                feedback.classList.add("incorrect");
                feedback.textContent = error instanceof Error
                    ? `Your score couldn't be saved: ${error.message}`
                    : "Your score couldn't be saved. Check your browser storage and try again.";
                feedback.hidden = false;
            }
        }

        answerOptions.addEventListener("click", (event) => {
            const button = event.target.closest(".answer-button");
            if (!button || !answerOptions.contains(button) || game.answers[game.currentIndex]) {
                return;
            }

            const answer = button.dataset.answer;
            const question = game.questions[game.currentIndex];
            const updatedGame = {
                ...game,
                answers: [
                    ...game.answers,
                    {
                        answer,
                        isCorrect: answer === question.correctAnswer
                    }
                ]
            };

            try {
                persistGame(updatedGame);
                game = updatedGame;
                renderQuestion(false);
            } catch (error) {
                showGameError(error);
            }
        });

        nextButton.addEventListener("click", () => {
            if (!game.answers[game.currentIndex]) {
                return;
            }
            if (game.currentIndex === game.questions.length - 1) {
                finishGame();
                return;
            }

            const updatedGame = { ...game, currentIndex: game.currentIndex + 1 };
            try {
                persistGame(updatedGame);
                game = updatedGame;
                renderQuestion(true);
            } catch (error) {
                showGameError(error);
            }
        });

        renderQuestion(false);
    }

    function formatDate(value) {
        const date = new Date(value);
        if (Number.isNaN(date.getTime())) {
            return "Date unavailable";
        }
        return new Intl.DateTimeFormat(undefined, {
            dateStyle: "medium",
            timeStyle: "short"
        }).format(date);
    }

    function formatDuration(seconds) {
        if (!Number.isInteger(seconds) || seconds < 0) {
            return "Duration unavailable";
        }

        const minutes = Math.floor(seconds / 60);
        const remainingSeconds = seconds % 60;
        if (minutes === 0) {
            return `${remainingSeconds}s`;
        }
        return `${minutes}m ${remainingSeconds}s`;
    }

    function initStats() {
        const dashboard = document.getElementById("stats-dashboard");
        const error = document.getElementById("stats-error");
        const history = document.getElementById("game-history");
        const emptyHistory = document.getElementById("empty-history");
        const clearButton = document.getElementById("clear-stats");

        function render() {
            let games;
            try {
                games = readStats();
            } catch (exception) {
                dashboard.hidden = true;
                showNotice(
                    error,
                    exception instanceof Error ? exception.message : "Stats could not be loaded.",
                    true
                );
                return;
            }

            error.hidden = true;
            dashboard.hidden = false;
            document.getElementById("games-played").textContent = String(games.length);
            emptyHistory.hidden = games.length > 0;
            clearButton.hidden = games.length === 0;
            history.replaceChildren();

            if (games.length === 0) {
                document.getElementById("best-score").textContent = "—";
                document.getElementById("average-accuracy").textContent = "—";
                return;
            }

            const best = games.reduce((currentBest, game) => (
                game.score / game.total > currentBest.score / currentBest.total ? game : currentBest
            ));
            const averageAccuracy = Math.round(
                games.reduce((total, game) => total + (game.score / game.total), 0) / games.length * 100
            );
            document.getElementById("best-score").textContent = `${best.score}/${best.total}`;
            document.getElementById("average-accuracy").textContent = `${averageAccuracy}%`;

            games.slice(0, 10).forEach((game, index) => {
                const item = document.createElement("li");
                const details = document.createElement("div");
                const title = document.createElement("strong");
                const time = document.createElement("time");
                const duration = document.createElement("small");
                const score = document.createElement("span");

                title.textContent = `Round ${games.length - index}`;
                time.dateTime = game.completedAt;
                time.textContent = formatDate(game.completedAt);
                duration.className = "game-duration";
                duration.textContent = `Time: ${formatDuration(game.durationSeconds)}`;
                score.className = "game-score";
                score.textContent = `${game.score} / ${game.total}`;

                details.append(title, time, duration);
                item.append(details, score);
                history.append(item);
            });
        }

        clearButton.addEventListener("click", () => {
            if (!window.confirm("Clear all Trivia Quest stats saved in this browser?")) {
                return;
            }

            try {
                window.localStorage.removeItem(STATS_KEY);
                render();
            } catch (exception) {
                showNotice(
                    error,
                    exception instanceof Error ? exception.message : "Stats could not be cleared.",
                    true
                );
            }
        });

        render();
    }

    initThemeToggle();

    const page = document.body.dataset.page;
    if (page === "setup") {
        const categorySelect = document.getElementById("category");
        const selectedCategory = document.getElementById("selected-category");
        const questionCountSelect = document.getElementById("question-count");
        const selectedQuestionCount = document.getElementById("selected-question-count");
        const challengeHeading = document.getElementById("challenge-heading");
        const difficultySelect = document.getElementById("difficulty");
        const selectedDifficulty = document.getElementById("selected-difficulty");
        const questionTypeSelect = document.getElementById("question-type");
        const selectedQuestionType = document.getElementById("selected-question-type");

        function updateSetupSummary() {
            const amount = questionCountSelect.value || "0";
            selectedQuestionCount.textContent = amount;
            challengeHeading.textContent = `One round. ${amount} questions.`;
            selectedDifficulty.textContent = `${difficultySelect.value} difficulty`;
            selectedQuestionType.textContent =
                questionTypeSelect.options[questionTypeSelect.selectedIndex].text;
        }

        categorySelect.addEventListener("change", () => {
            selectedCategory.textContent = categorySelect.options[categorySelect.selectedIndex].text;
        });
        questionCountSelect.addEventListener("input", updateSetupSummary);
        difficultySelect.addEventListener("change", updateSetupSummary);
        questionTypeSelect.addEventListener("change", updateSetupSummary);
        document.getElementById("setup-form").addEventListener("submit", startGame);
        updateSetupSummary();
        loadCategories();
    } else if (page === "game") {
        initGame();
    } else if (page === "stats") {
        initStats();
    }
})();
