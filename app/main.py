from fastapi import FastAPI
from fastapi.responses import HTMLResponse
from pydantic import BaseModel
from mangum import Mangum
from pathlib import Path

app = FastAPI()

# In-memory store (resets on cold starts; swap with DynamoDB for production)
tasks = [
    {"id": 1, "title": "Configure Lambda Function URL", "done": True},
    {"id": 2, "title": "Test Python FastAPI backend", "done": False},
]

class TaskCreate(BaseModel):
    title: str

# 1. Serve the simple frontend
@app.get("/", response_class=HTMLResponse)
def serve_frontend():
    html_path = Path(__file__).parent / "static" / "index.html"
    return html_path.read_text(encoding="utf-8")

# 2. API Backend Endpoints
@app.get("/api/tasks")
def get_tasks():
    return {"tasks": tasks}

@app.post("/api/tasks")
def add_task(task: TaskCreate):
    new_task = {
        "id": len(tasks) + 1,
        "title": task.title,
        "done": False
    }
    tasks.append(new_task)
    return new_task

# 3. AWS Lambda Entry Point
handler = Mangum(app)