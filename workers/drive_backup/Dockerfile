FROM python:3.12-slim
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY archive.py coverage.json worker.py ./
USER 10001:10001
ENTRYPOINT ["python", "/app/worker.py"]
CMD ["run"]
