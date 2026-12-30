const video = document.getElementById("video");
const canvas = document.getElementById("canvas");
const ctx = canvas.getContext("2d");

const statusText = document.getElementById("status");
const directionText = document.getElementById("direction");
const startBtn = document.getElementById("startBtn");

let model = null;
let cameraStream = null;
let cameraRunning = false;
let detecting = false;

let positionHistory = [];
let previousDirection = "STOP";
let stableCount = 0;
let missedFrames = 0;

// Smooth tracking variables
let smoothBox = null;
let smoothScore = null;

// Settings
const CONFIDENCE = 0.50;
const LEFT_LIMIT = 0.40;
const RIGHT_LIMIT = 0.60;
const HISTORY_SIZE = 5;
const SMOOTHING = 0.25;

// Update direction
function updateDirection(direction) {
    directionText.innerText = "DIRECTION: " + direction;
}

// Reset tracking
function resetTracking() {
    positionHistory = [];
    previousDirection = "STOP";
    stableCount = 0;
    missedFrames = 0;
    smoothBox = null;
    smoothScore = null;

    updateDirection("STOP");
}

// Load AI Model
async function loadModel() {
    try {
        statusText.innerText = "Loading AI Model...";
        startBtn.disabled = true;

        model = await cocoSsd.load({
            base: "lite_mobilenet_v2"
        });

        statusText.innerText = "AI Model Ready!";
        startBtn.disabled = false;

    } catch (error) {
        statusText.innerText = "AI Model Loading Failed!";
        console.error(error);
    }
}

// Start Camera
async function startCamera() {
    if (!model || cameraRunning) return;

    try {
        startBtn.disabled = true;
        statusText.innerText = "Starting Camera...";

        cameraStream = await navigator.mediaDevices.getUserMedia({
            video: {
                facingMode: "user"
            },
            audio: false
        });

        video.srcObject = cameraStream;
        await video.play();

        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;

        resetTracking();

        cameraRunning = true;
        startBtn.innerText = "STOP CAMERA";
        startBtn.disabled = false;

        statusText.innerText = "Camera Started";

        detectPerson();

    } catch (error) {
        console.error(error);
        statusText.innerText = "Camera Access Failed!";

        startBtn.innerText = "START CAMERA";
        startBtn.disabled = false;
    }
}

// Stop Camera
function stopCamera() {
    cameraRunning = false;

    if (cameraStream) {
        cameraStream.getTracks().forEach(track => track.stop());
        cameraStream = null;
    }

    video.srcObject = null;

    ctx.clearRect(0, 0, canvas.width, canvas.height);

    resetTracking();

    statusText.innerText = "Camera Stopped";
    startBtn.innerText = "START CAMERA";
    startBtn.disabled = false;
}

// Start / Stop Button
startBtn.addEventListener("click", () => {
    if (cameraRunning) {
        stopCamera();
    } else {
        startCamera();
    }
});

// Calculate Direction
function calculateDirection(centerX) {
    const position = centerX / canvas.width;

    if (position < LEFT_LIMIT) return "LEFT";
    if (position > RIGHT_LIMIT) return "RIGHT";

    return "CENTER";
}

// Stable Direction
function getStableDirection(newDirection) {
    if (newDirection === previousDirection) {
        stableCount++;
    } else {
        previousDirection = newDirection;
        stableCount = 1;
    }

    if (stableCount >= 2) {
        return newDirection;
    }

    return directionText.innerText.replace("DIRECTION: ", "");
}

// Smooth Bounding Box
function smoothDetection(person) {
    const [x, y, width, height] = person.bbox;

    if (smoothBox === null) {
        smoothBox = [x, y, width, height];
        smoothScore = person.score;
    } else {
        smoothBox = smoothBox.map((oldValue, index) =>
            oldValue + SMOOTHING * (
                person.bbox[index] - oldValue
            )
        );

        smoothScore += SMOOTHING * (
            person.score - smoothScore
        );
    }

    return {
        bbox: smoothBox,
        score: smoothScore
    };
}

// Human Detection
async function detectPerson() {
    if (!cameraRunning || detecting) return;

    detecting = true;

    try {
        if (video.readyState >= 2) {
            const predictions = await model.detect(video);

            if (!cameraRunning) {
                detecting = false;
                return;
            }

            ctx.clearRect(0, 0, canvas.width, canvas.height);

            const people = predictions.filter(person =>
                person.class === "person" &&
                person.score >= CONFIDENCE
            );

            if (people.length > 0) {
                missedFrames = 0;

                // Select largest detected person
                const person = people.reduce((largest, current) => {
                    const largestArea =
                        largest.bbox[2] * largest.bbox[3];

                    const currentArea =
                        current.bbox[2] * current.bbox[3];

                    return currentArea > largestArea
                        ? current
                        : largest;
                });

                // Apply smoothing
                const smoothPerson = smoothDetection(person);

                const [x, y, width, height] =
                    smoothPerson.bbox;

                // Draw smooth green box
                ctx.strokeStyle = "#00ffad";
                ctx.lineWidth = 4;
                ctx.strokeRect(x, y, width, height);

                // Smooth percentage display
                ctx.fillStyle = "#00ffad";
                ctx.font = "20px Arial";

                ctx.fillText(
                    "PERSON " +
                    Math.round(smoothPerson.score * 100) + "%",
                    x,
                    y > 25 ? y - 5 : 25
                );

                // Calculate center
                const centerX = x + width / 2;

                positionHistory.push(centerX);

                if (positionHistory.length > HISTORY_SIZE) {
                    positionHistory.shift();
                }

                const averageX =
                    positionHistory.reduce(
                        (sum, value) => sum + value, 0
                    ) / positionHistory.length;

                const newDirection =
                    calculateDirection(averageX);

                const finalDirection =
                    getStableDirection(newDirection);

                updateDirection(finalDirection);

                statusText.innerText =
                    "HUMAN DETECTED: " + people.length;

            } else {
                missedFrames++;

                if (missedFrames >= 3) {
                    resetTracking();
                    statusText.innerText = "NO HUMAN DETECTED";
                } else {
                    statusText.innerText = "Searching Human...";
                }
            }
        }

    } catch (error) {
        console.error(error);
        statusText.innerText = "Detection Error!";
    }

    detecting = false;

    if (cameraRunning) {
        setTimeout(detectPerson, 100);
    }
}

// Load model
loadModel();